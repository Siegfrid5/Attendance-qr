// Portable Web Crypto: raw bearer tokens never become database identifiers.
import { ConfigurationError, SessionError } from '../errors/index.ts';
const encoder = new TextEncoder();
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
function decode(value: string) { return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0)); }
export function newSessionToken() { return encode(crypto.getRandomValues(new Uint8Array(32))); }
export async function sha256(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), b => b.toString(16).padStart(2, '0')).join('');
}
export async function sessionDigest(token: unknown) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || encode(decode(token)) !== token) throw new SessionError('Invalid session credential');
  return sha256(token);
}
export function assertSessionSecret(secret: unknown) {
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  try { bytes = decode(secret as string); } catch {}
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret) || bytes?.length !== 32 || encode(bytes) !== secret)
    throw new ConfigurationError('SESSION_SECRET must be a canonical base64url-encoded 32-byte secret');
  return bytes;
}
export async function csrfKey(secret: unknown) {
  return crypto.subtle.importKey('raw', assertSessionSecret(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
export async function csrfToken(key: CryptoKey, digest: string) {
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode('dovetail:csrf:' + digest))));
}
export async function verifyCsrf(key: CryptoKey, digest: string, value: unknown) {
  try {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value) || encode(decode(value)) !== value) return false;
    return await crypto.subtle.verify('HMAC', key, decode(value), encoder.encode('dovetail:csrf:' + digest));
  } catch { return false; }
}
