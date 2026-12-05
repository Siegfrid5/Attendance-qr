// A real relational module fixture: no post rows, elevated runtime grants or alternate auth.
import type { ModuleDefinition } from '../../core/modules/registry.ts';
import type { ServerModule } from '../../server/modules.ts';
import type { Runtime, ServerContext } from '../../server/runtime.ts';
import { actorContext, body, send, services } from '../../server/runtime.ts';
import { authorizeModule } from '../../core/modules/authority.ts';
import type { ActorContext } from '../../core/modules/authority.ts';
import type { Logger } from '../../core/logging/logger.ts';
import { AuthorizationError, InputValidationError } from '../../core/errors/index.ts';
export const domainDefinition = { id: 'records', name: 'Records', route: '/records', session: { authenticated: true } } satisfies ModuleDefinition;
interface RecordRow { uid: string; creator_uid: string; label: string; }
function context(c: ServerContext): ActorContext {
    const session = c.get('session');
    if (!session) throw new AuthorizationError('DENY_INVALID_ACTOR');
    return actorContext(session);
}
export function recordService(runtime: Runtime, logger: Logger): {
    list(context: ActorContext): Promise<RecordRow[]>;
    create(context: ActorContext, input: unknown): Promise<RecordRow>;
} {
    const definition = runtime.registry.get(domainDefinition.id);
    return {
        async list(context): Promise<RecordRow[]> {
            try {
                return await runtime.database.transaction(async function readRecords(tx): Promise<RecordRow[]> {
                    const actor = await authorizeModule(tx, context, definition, 'view', runtime.config);
                    const all = actor?.role === 'IT' || actor?.role === 'admin';
                    return tx.execute<RecordRow>('SELECT uid,creator_uid,label FROM module_records WHERE $1::boolean OR creator_uid=$2 ORDER BY uid', [all, actor?.uid ?? null]);
                });
            } catch (error) { throw error; }
        },
        async create(context, input): Promise<RecordRow> {
            try {
                if (!input || typeof input !== 'object' || !('label' in input) || Object.keys(input).length !== 1
                    || typeof input.label !== 'string' || !input.label.trim() || new TextEncoder().encode(input.label).length > 80)
                    throw new InputValidationError('A label of 1–80 bytes is required');
                const label = input.label;
                return await logger.transaction(async function insertRecord(tx): Promise<RecordRow> {
                    const actor = await authorizeModule(tx, context, definition, 'create', runtime.config);
                    if (!actor) throw new AuthorizationError('DENY_INVALID_ACTOR');
                    const [record] = await tx.execute<RecordRow>('INSERT INTO module_records(uid,creator_uid,label) VALUES ($1,$2,$3) RETURNING uid,creator_uid,label', [crypto.randomUUID(), actor.uid, label]);
                    if (!record) throw new Error('Record insertion returned no row');
                    await tx.audit({ kind: 'module_mutation', actorRole: actor.role, actorUid: actor.uid, action: 'record_created', module: definition.id, targetUid: record.uid, outcome: 'success', sessionId: context.sessionId, ip: context.ip });
                    return record;
                });
            } catch (error) { throw error; }
        },
    };
}
export const domainRoutes: ServerModule = {
    id: domainDefinition.id,
    register(app, runtime): void {
        app.get('/records', async function listRecords(c): Promise<Response> {
            try { return send(c, await recordService(runtime, services(c).logger).list(context(c))); }
            catch (error) { throw error; }
        });
        app.post('/records', async function createRecord(c): Promise<Response> {
            try { return send(c, await recordService(runtime, services(c).logger).create(context(c), await body(c, runtime)), 201); }
            catch (error) { throw error; }
        });
        app.get('/failure', function failingOperation(): never { throw new Error('DO-NOT-STORE: credentials, request body, SQL'); });
    },
};
