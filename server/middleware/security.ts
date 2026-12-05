// Cookie-mode unsafe requests require consistent origin metadata as well as CSRF proof.
import { CsrfError, HttpInputError } from '../../core/errors/index.ts';
import { signCapability, verifyCapability } from '../../core/lib/capabilities.ts';
import { newSessionToken, sessionDigest } from '../../core/session/tokens.ts';
export function assertOrigin(request: Request, origin: string) {
    const supplied = request.headers.get('origin'), site = request.headers.get('sec-fetch-site');
    if (supplied !== null && supplied !== origin || site !== null && site !== 'same-origin' || supplied === null && site !== 'same-origin')
        throw new CsrfError('Invalid request origin');
}
export function singleCookie(request: Request, name: string): string | null {
    const matches = (request.headers.get('cookie') ?? '').split(';').map(v => v.trim()).filter(v => v.startsWith(name + '='));
    if (matches.length > 1)
        throw new CsrfError('Ambiguous login challenge');
    return matches[0]?.slice(name.length + 1) ?? null;
}
interface Challenge {
    nonceHash: string;
    origin: string;
    purpose: 'login';
    expires: number;
}
export function createPreAuth({ secret, origin, seconds, secure, now = Date.now }: {
    secret: string;
    origin: string;
    seconds: number;
    secure: boolean;
    now?: () => number;
}) {
    const name = secure ? '__Host-dovetail_login' : 'dovetail_login';
    const cookie = (value: string, age = seconds) => name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age + (secure ? '; Secure' : '');
    return { clear: () => cookie('', 0), async issue() { const nonce = newSessionToken(); return { cookie: cookie(nonce), token: await signCapability(secret, 'dovetail:preauth:v1', { nonceHash: await sessionDigest(nonce), origin, purpose: 'login', expires: now() + seconds * 1000 }) }; }, async verify(request: Request) {
            try {
                const nonce = singleCookie(request, name);
                if (!nonce)
                    throw Error();
                const proof = await verifyCapability<Challenge>(secret, 'dovetail:preauth:v1', request.headers.get('x-csrf-token') ?? '');
                if (proof.nonceHash !== await sessionDigest(nonce) || proof.origin !== origin || proof.purpose !== 'login' || !Number.isFinite(proof.expires) || proof.expires <= now() || proof.expires > now() + seconds * 1000)
                    throw Error();
            }
            catch {
                throw new CsrfError('Invalid login challenge');
            }
        } };
}
export async function boundedJson(request: Request, maximum: number): Promise<unknown> {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? ''))
        throw new HttpInputError('JSON content type required', 415);
    const reader = request.body?.getReader();
    if (!reader)
        throw new HttpInputError('JSON body required', 400);
    let total = 0;
    const parts: Uint8Array[] = [];
    try {
        for (;;) {
            const next = await reader.read();
            if (next.done)
                break;
            total += next.value.length;
            if (total > maximum)
                throw new HttpInputError('Request body too large', 413);
            parts.push(next.value);
        }
    }
    finally {
        await reader.cancel();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        bytes.set(part, offset);
        offset += part.length;
    }
    try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
    catch {
        throw new HttpInputError('Invalid JSON body', 400);
    }
}
