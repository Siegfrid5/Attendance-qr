// Transport-independent bridge. Public anonymous access never fabricates an actor.
import type { DovetailConfig } from '../lib/validate.ts';
import type { SessionManager, ValidatedSession, IssuedSession, AnonymousSession } from '../session/session-manager.ts';
import type { AuditContext } from './logger.ts';
import { validateConfig } from '../lib/validate.ts';
import { readCredentials, cookieHeader, assertCookieContext } from '../session/cookies.ts';
import { csrfKey, csrfToken, verifyCsrf, assertSessionSecret } from '../session/tokens.ts';
import { SessionError, CsrfError } from '../errors/index.ts';
export function createSessionBridge({ sessions, config, secret, mode = 'production', origin }: SessionBridgeOptions): SessionBridge {
  config = validateConfig(config);
  assertCookieContext(config.session.cookie,config.session.development,{mode,origin});
  if (config.session.transport === 'cookie') assertSessionSecret(secret);
  let keyPromise: Promise<CryptoKey> | undefined;
  const key = () => keyPromise ??= csrfKey(secret);
  return async function resolve(request: Request, { publicAccess = false, clientIp = null, operatorRef = null }: BridgeRequestOptions = {}) {
    const token = readCredentials(request,config.session), safe = ['GET','HEAD','OPTIONS'].includes(request.method);
    const context = {ip:clientIp,operatorRef};
    let result: ValidatedSession | IssuedSession | AnonymousSession;
    if (token) result = await sessions.validate(token,context);
    else if (publicAccess && ['GET','HEAD'].includes(request.method)) result = await sessions.issueGuest(context);
    else throw new SessionError('Session required');
    const cookieMode = config.session.transport === 'cookie';
    if (!safe && cookieMode && (!result.session || !await verifyCsrf(await key(),result.session.id,request.headers.get('x-csrf-token'))))
      throw new CsrfError('Invalid CSRF token');
    const cookies = cookieMode && result.session && (result.token || token) ? [cookieHeader(result.token ?? token!,result.session,config.session,{mode,origin})] : [];
    return { ...result, csrfToken: cookieMode && result.session ? await csrfToken(await key(),result.session.id) : null,
      context:{sessionId:result.session?.id ?? null,ip:clientIp,operatorRef},cookies };
  };
}

export interface SessionBridgeOptions {
  sessions: Pick<SessionManager, 'validate' | 'issueGuest'>; config: DovetailConfig; secret?: string; mode?: string; origin?: string;
}
export interface BridgeRequestOptions { publicAccess?: boolean; clientIp?: string | null; operatorRef?: string | null; }
export type BridgeResult = (ValidatedSession | IssuedSession | AnonymousSession) & { csrfToken: string | null; context: AuditContext; cookies: string[] };
export type SessionBridge = (request: Request, options?: BridgeRequestOptions) => Promise<BridgeResult>;
