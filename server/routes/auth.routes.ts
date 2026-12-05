// Login does not require a guest session. Only server-validated authority reaches issuance.
import type { createHttpApp } from '../../core/lib/http.ts';
import type { ServerEnv, Runtime } from '../runtime.ts';
import { services, body, send, credentials, resolveSession, object } from '../runtime.ts';
import { assertOrigin } from '../middleware/security.ts';
import { cookieHeader } from '../../core/session/cookies.ts';
import { csrfKey, csrfToken } from '../../core/session/tokens.ts';
import type { LoginInput } from '../../core/auth/login.ts';
import { forgetRemembered } from '../../modules/feeding/server/devices.ts';
export function registerAuth(app: InstanceType<typeof createHttpApp<ServerEnv>>, r: Runtime): void {
    app.get('/api/auth/csrf', async (c) => { credentials(c, r); const proof = await r.preAuth.issue(); c.header('set-cookie', proof.cookie, { append: true }); return send(c, { csrfToken: proof.token }); });
    app.get('/api/auth/session', async (c) => {
        if (!credentials(c, r))
            return send(c, { actor: null, csrfToken: null });
        const s = await resolveSession(c, r);
        return send(c, { actor: s.actor, csrfToken: s.csrfToken, idleExpiresAt: s.session?.idleExpiresAt, absoluteExpiresAt: s.session?.absoluteExpiresAt,
            ...(s.actor?.role === 'IT' && s.session ? { installationId: s.session.installationId, audience: s.session.audience, gatewayProfile: r.config.overwatch.gateway ?? null, contractVersion: '1.0' } : {}) });
    });
    const login = (channel: 'normal' | 'overwatch') => async (c: import('../runtime.ts').ServerContext) => {
        const previous = credentials(c, r);
        if (r.config.session.transport === 'cookie') {
            assertOrigin(c.req.raw, r.origin);
            await r.preAuth.verify(c.req.raw);
        }
        const input = object(await body(c, r, true));
        const result = await services(c).auth.login(input as unknown as LoginInput, channel, { ip: services(c).ip, replaceToken: previous, operatorRef: services(c).operatorRef });
        if (r.feeding) await forgetRemembered(c, r);
        if (r.config.session.transport === 'cookie')
            c.header('set-cookie', cookieHeader(result.token, result.session, r.config.session, { mode: r.mode, origin: r.origin }), { append: true });
        c.header('set-cookie', r.preAuth.clear(), { append: true });
        return send(c, { actor: result.actor, csrfToken: r.config.session.transport === 'cookie' ? await csrfToken(await csrfKey(r.sessionSecret), result.session.id) : null, idleExpiresAt: result.session.idleExpiresAt, absoluteExpiresAt: result.session.absoluteExpiresAt, ...(r.config.session.transport === 'header' ? { token: result.token } : {}),
            ...(result.actor.role === 'IT' ? { installationId: result.session.installationId, audience: result.session.audience, gatewayProfile: r.config.overwatch.gateway ?? null, contractVersion: '1.0' } : {}) });
    };
    if (r.config.overwatch.duty !== 'head') app.post('/api/auth/login', login('normal'));
    if (r.it) app.post(r.it.loginPath + '/session', login('overwatch'));
    app.post('/api/auth/logout', async (c) => { await resolveSession(c, r); if (r.feeding) await forgetRemembered(c, r); await services(c).sessions.revoke(credentials(c, r), { ip: services(c).ip }); c.header('set-cookie', cookieHeader(null, null, r.config.session, { mode: r.mode, origin: r.origin }), { append: true }); return send(c, { loggedOut: true }); });
    app.post('/api/auth/logout-all', async (c) => {
        const s = await resolveSession(c, r);
        if (r.feeding) await forgetRemembered(c, r, s.session?.accountUid ?? undefined);
        if (s.session?.accountUid)
            await services(c).sessions.revokeAll(s.session.accountUid, { ip: services(c).ip });
        else
            await services(c).sessions.revoke(credentials(c, r), { ip: services(c).ip });
        c.header('set-cookie', cookieHeader(null, null, r.config.session, { mode: r.mode, origin: r.origin }), { append: true });
        return send(c, { loggedOut: true });
    });
}
