// Only serializable presentation metadata reaches the client; files and grants stay server-side.
import type { createHttpApp } from '../../core/lib/http.ts';
import type { Runtime, ServerEnv } from '../runtime.ts';
import { resolveSession, send, describeModule } from '../runtime.ts';
export function registerModules(app: InstanceType<typeof createHttpApp<ServerEnv>>, r: Pick<Runtime, 'config' | 'origin' | 'registry' | 'it' | 'itEnabled' | 'feeding'>): void {
    app.get('/api/modules', async (c) => { const s = await resolveSession(c, r, !r.feeding); return send(c, r.registry.definitions().map(m => describeModule(m, s, r)).filter(Boolean)); });
    app.get('/api/ui/page', async (c) => {
        const path = c.req.query('path');
        if (r.it && path === r.it.loginPath)
            return send(c, { screen: 'overwatch-login' });
        if (r.config.overwatch.duty === 'head' || r.feeding) await resolveSession(c, r);
        const module = r.registry.definitions().find(m => m.route === path);
        if (!r.itEnabled && module?.id === 'it-dashboard') return c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
        return module ? send(c, { screen: 'module', id: module.id }) : c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    });
}
