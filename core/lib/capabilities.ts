// Domain-separated HMAC capabilities share key material, never their signing domains.
import { assertSessionSecret } from '../session/tokens.ts';
import { InputValidationError } from '../errors/index.ts';
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
function decode(value: string): Uint8Array<ArrayBuffer> {
    if (!/^[A-Za-z0-9_-]+$/.test(value))
        throw new InputValidationError('Invalid capability');
    return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}
async function key(secret: string) { return crypto.subtle.importKey('raw', assertSessionSecret(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
export async function signCapability(secret: string, domain: string, payload: object): Promise<string> {
    const body = encode(new TextEncoder().encode(JSON.stringify(payload)));
    return body + '.' + encode(new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret), new TextEncoder().encode(domain + ':' + body))));
}
export async function verifyCapability<T>(secret: string, domain: string, token: string): Promise<T> {
    try {
        if (token.length > 200000)
            throw new Error();
        const [body, signature, ...extra] = token.split('.');
        if (extra.length || !body || !signature || !await crypto.subtle.verify('HMAC', await key(secret), decode(signature), new TextEncoder().encode(domain + ':' + body)))
            throw new Error();
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(body))) as T;
    }
    catch {
        throw new InputValidationError('Invalid capability');
    }
}
