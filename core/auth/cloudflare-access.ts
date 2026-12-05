// Verify Access at the origin too; a forwarded header or deployment URL is not proof of admission.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { sameSecret } from '../lib/security.ts';
import { assertSessionSecret } from '../session/tokens.ts';
import { AuthorizationError, ConfigurationError } from '../errors/index.ts';

const MAXIMUM_TOKEN_BYTES = 16384;
const KEY_FETCH_TIMEOUT_MS = 5000;
const KEY_CACHE_MS = 600000;
const CLOCK_TOLERANCE_SECONDS = 5;
export interface CloudflareAccessOptions {
  readonly issuer: string;
  readonly audience: string;
  readonly origin: string;
  readonly originSecret: string;
  readonly keys?: JWTVerifyGetKey;
}
export type AccessVerifier = (request: Request) => Promise<string | null>;

export function createCloudflareAccess(options: CloudflareAccessOptions): AccessVerifier {
  if (!/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(options.issuer) ||
      !/^[a-f0-9]{64}$/.test(options.audience) || new URL(options.origin).origin !== options.origin ||
      new URL(options.origin).protocol !== 'https:')
    throw new ConfigurationError('Canonical Cloudflare Access issuer, audience and private HTTPS origin required');
  assertSessionSecret(options.originSecret);
  const keys = options.keys ?? createRemoteJWKSet(new URL(options.issuer + '/cdn-cgi/access/certs'), {
    timeoutDuration: KEY_FETCH_TIMEOUT_MS, cacheMaxAge: KEY_CACHE_MS,
  });
  return async function verifyAccess(request: Request): Promise<string> {
    try {
      if (new URL(request.url).origin !== options.origin ||
          !sameSecret(options.originSecret, request.headers.get('x-dovetail-origin-secret')))
        throw new AuthorizationError('DENY_PROTECTED_IT');
      const token = request.headers.get('cf-access-jwt-assertion');
      if (!token || token.length > MAXIMUM_TOKEN_BYTES) throw new AuthorizationError('DENY_PROTECTED_IT');
      const { payload } = await jwtVerify(token, keys, {
        issuer: options.issuer, audience: options.audience, algorithms: ['RS256'],
        requiredClaims: ['exp', 'iat', 'sub'],
      });
      if (typeof payload.iat !== 'number' || payload.iat > Date.now() / 1000 + CLOCK_TOLERANCE_SECONDS ||
          payload.type !== 'app' || typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 256 ||
          typeof payload.email !== 'string' || !payload.email || payload.email.length > 320)
        throw new AuthorizationError('DENY_PROTECTED_IT');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(options.issuer + '\n' + payload.sub));
      return Array.from(new Uint8Array(digest), function hex(byte): string { return byte.toString(16).padStart(2, '0'); }).join('');
    } catch { throw new AuthorizationError('DENY_PROTECTED_IT'); }
  };
}
