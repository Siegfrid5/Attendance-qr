// Cookie parsing/serialization with a deliberately explicit localhost exception.
import type { SessionConfig } from '../lib/validate.ts';
import type { SessionMetadata } from './session-manager.ts';
import { ConfigurationError, SessionError } from '../errors/index.ts';
export function assertCookieContext(cookie: SessionConfig['cookie'], development: SessionConfig['development'], { mode = 'production', origin }: CookieContext = {}) {
  if (cookie.secure) return;
  let url;
  try { url = new URL(origin!); } catch {}
  if (!development.insecureLocalhost || mode !== 'development' || url?.protocol !== 'http:' ||
      url.hostname !== 'localhost' || cookie.name.startsWith('__Host-') || cookie.name.startsWith('__Secure-'))
    throw new ConfigurationError('Insecure cookies require explicit development mode and http://localhost');
}
export function cookieHeader(token: string | null, session: Pick<SessionMetadata, 'idleExpiresAt' | 'absoluteExpiresAt'> | null, config: SessionConfig, context: CookieContext = {}) {
  assertCookieContext(config.cookie, config.development, context);
  const seconds = token ? Math.max(0, Math.floor((Math.min(new Date(session!.idleExpiresAt).getTime(), new Date(session!.absoluteExpiresAt).getTime()) - (context.now ?? Date.now())) / 1000)) : 0;
  return config.cookie.name + '=' + (token ?? '') + '; Path=/; HttpOnly; SameSite=' + config.cookie.sameSite +
    (config.cookie.secure ? '; Secure' : '') + '; Max-Age=' + seconds;
}
export function readCredentials(request: Pick<Request, 'headers'>, config: SessionConfig) {
  const cookies = (request.headers.get('cookie') ?? '').split(';').map(value => value.trim())
    .filter(value => value.split('=', 1)[0] === config.cookie.name);
  const authorization = request.headers.get('authorization');
  if (cookies.length > 1 || (cookies.length && authorization)) throw new SessionError('Ambiguous session credentials');
  if (config.transport === 'header') {
    if (cookies.length) throw new SessionError('Unexpected cookie credential');
    if (authorization == null) return null;
    if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new SessionError('Invalid bearer credential');
    return authorization.slice(7);
  }
  if (authorization != null) throw new SessionError('Unexpected header credential');
  if (!cookies.length) return null;
  const token = cookies[0].slice(config.cookie.name.length + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new SessionError('Invalid cookie credential');
  return token;
}

export interface CookieContext { mode?: string; origin?: string; now?: number; }
