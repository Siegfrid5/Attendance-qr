// Account routes pass only validated session identity, never caller-supplied actor roles.
import type { createHttpApp } from '../../core/lib/http.ts';
import type { ServerEnv, HttpRuntime } from '../runtime.ts';
import { services, body, send, resolveSession } from '../runtime.ts';
import { AuthorizationError } from '../../core/errors/index.ts';
export function registerAccounts(app: InstanceType<typeof createHttpApp<ServerEnv>>, r: HttpRuntime): void {
    const actor = async (c: import('../runtime.ts').ServerContext) => {
        const s = await resolveSession(c, r);
        if (!s.actor)
            throw new AuthorizationError('DENY_INVALID_ACTOR');
        return { uid: s.actor.uid, context: s.context };
    };
    app.get('/api/accounts', async (c) => {
        const a = await actor(c);
        const accounts = await services(c).accounts.list(a.uid, { includeDeleted: !r.feeding && c.req.query('includeDeleted') === 'true' }, a.context);
        if (!r.feeding) return send(c, accounts);
        return send(c, {
            admins: accounts.filter(row => row.role === 'admin').map(row => row.username).sort(),
            officers: accounts.filter(row => row.role === 'member').map(row => row.username).sort(),
        });
    });
    app.get('/api/accounts/:uid', async (c) => { const a = await actor(c); const row = await services(c).accounts.get(a.uid, c.req.param('uid'), a.context); return send(c, r.feeding ? { username: row.username } : row); });
    app.post('/api/accounts', async (c) => { const a = await actor(c); const row = await services(c).accounts.create(a.uid, await body(c, r), a.context); return send(c, r.feeding ? { username: row.username } : row, 201); });
    app.patch('/api/accounts/:uid', async (c) => { const a = await actor(c); const row = await services(c).accounts.update(a.uid, c.req.param('uid'), await body(c, r), a.context); return send(c, r.feeding ? { username: row.username } : row); });
    app.delete('/api/accounts/:uid', async (c) => { const a = await actor(c); return send(c, await services(c).accounts.delete(a.uid, c.req.param('uid'), a.context)); });
}
