import { createPrivateKey, createPublicKey } from 'node:crypto';
import { CompactSign, compactDecrypt, compactVerify, importJWK, importPKCS8 } from 'jose';
import { offlineGrant, sealedPayload } from './validation.ts';
import type { OfflineGrant } from '../client/contracts.ts';
import { ConfigurationError } from '../../../core/errors/index.ts';

export interface FeedingKeys {
    signingKey: JsonWebKey;
    queueKey: JsonWebKey;
    sign(grant: OfflineGrant): Promise<string>;
    open(ciphertext: string): Promise<{ grant: OfflineGrant; event: ReturnType<typeof sealedPayload.parse>['event'] }>;
}

export async function createFeedingKeys(signingPem: string, queuePem: string): Promise<FeedingKeys> {
    try {
        const signing = createPrivateKey(signingPem.replaceAll('\\n', '\n'));
        const queue = createPrivateKey(queuePem.replaceAll('\\n', '\n'));
        if (signing.asymmetricKeyType !== 'ec' || signing.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
            || queue.asymmetricKeyType !== 'rsa' || (queue.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
            throw new Error('Invalid key type');
        const signingKey = createPublicKey(signing).export({ format: 'jwk' });
        const queueKey = createPublicKey(queue).export({ format: 'jwk' });
        const signKey = await importPKCS8(signing.export({ format: 'pem', type: 'pkcs8' }).toString(), 'ES256');
        const verifyKey = await importJWK(signingKey, 'ES256');
        const decryptKey = await importPKCS8(queue.export({ format: 'pem', type: 'pkcs8' }).toString(), 'RSA-OAEP-256');
        return {
            signingKey, queueKey,
            sign(grant) {
                return new CompactSign(new TextEncoder().encode(JSON.stringify(grant)))
                    .setProtectedHeader({ alg: 'ES256', typ: 'feeding-offline-v1' }).sign(signKey);
            },
            async open(ciphertext) {
                const envelope = await compactDecrypt(ciphertext, decryptKey, { keyManagementAlgorithms: ['RSA-OAEP-256'], contentEncryptionAlgorithms: ['A256GCM'] });
                const content = sealedPayload.parse(JSON.parse(new TextDecoder().decode(envelope.plaintext)));
                const verified = await compactVerify(content.grant, verifyKey, { algorithms: ['ES256'] });
                if (verified.protectedHeader.typ !== 'feeding-offline-v1') throw new Error('Invalid grant type');
                return { grant: offlineGrant.parse(JSON.parse(new TextDecoder().decode(verified.payload))), event: content.event };
            },
        };
    } catch {
        throw new ConfigurationError('Feeding requires a P-256 signing key and an RSA queue key in PKCS#8 PEM format');
    }
}
