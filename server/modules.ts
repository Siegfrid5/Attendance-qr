// Explicit trusted server registration; executable routes never enter module metadata or clients.
import { createHttpApp } from '../core/lib/http.ts';
import type { Runtime, ServerEnv } from './runtime.ts';
import { resolveSession, services } from './runtime.ts';
import { AuthorizationError, ConfigurationError } from '../core/errors/index.ts';
export interface ServerModule {
    readonly id: string;
    register(app: InstanceType<typeof createHttpApp<ServerEnv>>, runtime: Runtime): void;
}
export function registerServerModules(app: InstanceType<typeof createHttpApp<ServerEnv>>, runtime: Runtime, modules: readonly ServerModule[]): void {
    const seen = new Set<string>();
    for (const module of modules) {
        if (seen.has(module.id)) throw new ConfigurationError('Duplicate server module: ' + module.id);
        seen.add(module.id);
        const definition = runtime.registry.get(module.id);
        const router = new createHttpApp<ServerEnv>();
        router.use('*', async function moduleSession(c, next): Promise<void> {
            try {
                c.set('moduleId', definition.id);
                const session = await resolveSession(c, runtime, !!definition.publicRead);
                await next();
                const denied = c.error instanceof AuthorizationError;
                const safe = ['GET', 'HEAD'].includes(c.req.method);
                if (denied || !c.error && c.res.ok && (safe || session.actor?.role === 'IT')) {
                    const method = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(c.req.method) ? c.req.method.toLowerCase() : 'other';
                    await services(c).logger.record({
                        kind: denied ? 'permission_denial' : 'read', action: 'module_request:' + method,
                        module: definition.id, actorRole: session.actor?.role, actorUid: session.actor?.uid,
                        outcome: denied ? 'denied' : 'success', ...session.context,
                    });
                }
            } catch (error) { throw error; }
        });
        module.register(router, runtime);
        app.route('/api/modules/' + module.id, router);
    }
}
