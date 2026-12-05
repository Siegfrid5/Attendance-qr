// Runtime-safe comparison and IP canonicalization; host adapters own forwarding trust.
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
export function sameSecret(expected: string, provided: unknown): boolean {
    if (typeof provided !== 'string')
        return false;
    const a = new TextEncoder().encode(expected), b = new TextEncoder().encode(provided);
    return a.length === b.length && timingSafeEqual(a, b);
}
export function normalizeIp(input: unknown): string | null {
    if (typeof input !== 'string' || !isIP(input))
        return null;
    if (input.startsWith('::ffff:') && isIP(input.slice(7)) === 4)
        return input.slice(7);
    return isIP(input) === 6 ? new URL('http://[' + input + ']/').hostname.slice(1, -1) : input;
}
