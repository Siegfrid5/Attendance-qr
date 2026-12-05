// Add this export to modules/server.ts after configuring central grants.
import type { ServerModule } from '../../../server/modules.ts';
import { actorContext, send } from '../../../server/runtime.ts';
import { authorizeModule } from '../../../core/modules/authority.ts';
import { AuthorizationError } from '../../../core/errors/index.ts';
const definitionId = '__MODULE_ID__';
const routes: ServerModule = {
    id: definitionId,
    register(app, runtime): void {
        app.get('/', async function moduleOverview(c): Promise<Response> {
            try {
                const session = c.get('session');
                if (!session) throw new AuthorizationError('DENY_INVALID_ACTOR');
                const definition = runtime.registry.get(definitionId);
                await runtime.database.transaction(tx => authorizeModule(tx, actorContext(session), definition, 'view', runtime.config));
                return send(c, { id: definition.id, name: definition.name });
            } catch (error) { throw error; }
        });
    },
};
export default routes;
