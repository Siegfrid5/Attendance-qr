// IT data operations are tailored services, never general SQL or privileged host commands.
import type { createHttpApp } from '../../core/lib/http.ts';
import type { Runtime, ServerEnv } from '../runtime.ts';
import { services, requireIt, actorContext, send, body } from '../runtime.ts';
import { InputValidationError } from '../../core/errors/index.ts';
import { storageReport } from '../../core/storage/uploads.ts';
import { assertItAuthority } from '../../core/auth/it-authority.ts';
export function registerOverwatch(app: InstanceType<typeof createHttpApp<ServerEnv>>, r: Pick<Runtime, 'config' | 'origin' | 'database' | 'registry'>): void {
    app.get('/api/overwatch/modules', async (c) => {
        const s = await requireIt(c, r);
        const stored = await services(c).logger.transaction(async (tx) => {
            await assertItAuthority(tx, s.actor!.uid, s.context.sessionId, s.context.operatorRef);
            const rows = await tx.execute<{ id: string; name: string; route: string }>('SELECT id,name,route FROM modules ORDER BY id');
            await tx.audit({ kind: 'read', actorRole: 'IT', actorUid: s.actor!.uid, action: 'modules_viewed', module: 'modules', outcome: 'success', ...s.context });
            return rows;
        });
        return send(c, stored.map(m => ({ ...m, available: r.registry.definitions().some(d => d.id === m.id) })));
    });
    app.get('/api/overwatch/logs', async (c) => {
        const s = await requireIt(c, r);
        const limit = Number(c.req.query('limit') ?? 50), before = c.req.query('before') ?? null, module = c.req.query('module') ?? null;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || before !== null && !/^[1-9][0-9]*$/.test(before))
            throw new InputValidationError('Invalid log pagination');
        const rows = await services(c).logger.transaction(async (tx) => { await assertItAuthority(tx, s.actor!.uid, s.context.sessionId, s.context.operatorRef); const rows = await tx.execute('SELECT id::text AS id,actor_uid,action,module,target_uid,timestamp,outcome,session_id,ip,event_class,event_kind,source_role,operator_ref FROM logs WHERE ($1::bigint IS NULL OR id<$1) AND ($2::text IS NULL OR module=$2) ORDER BY id DESC LIMIT $3', [before, module, limit]); await tx.audit({ kind: 'read', actorRole: 'IT', actorUid: s.actor!.uid, action: 'logs_viewed', module: 'logs', outcome: 'success', ...s.context }); return rows; });
        return send(c, rows);
    });
    app.get('/api/overwatch/storage', async (c) => {
        const s = await requireIt(c, r);
        const report = await services(c).logger.transaction(async (tx) => {
            await assertItAuthority(tx, s.actor!.uid, s.context.sessionId, s.context.operatorRef);
            const report = await storageReport(tx);
            await tx.audit({ kind: 'read', actorRole: 'IT', actorUid: s.actor!.uid, action: 'storage_viewed', module: 'storage', outcome: 'success', ...s.context });
            return report;
        });
        return send(c, report);
    });
    app.get('/api/overwatch/cleanup', async (c) => { const s = await requireIt(c, r); return send(c, await services(c).cleanup.candidates(actorContext(s))); });
    app.post('/api/overwatch/cleanup/preview', async (c) => { const s = await requireIt(c, r), v = await body(c, r, false, 'cleanup-preview'); return send(c, await services(c).cleanup.preview(actorContext(s), v.selection, v.batch ?? 100)); });
    app.post('/api/overwatch/cleanup/confirm', async (c) => {
        const s = await requireIt(c, r), v = await body(c, r, false, 'cleanup-confirm');
        return send(c, await services(c).cleanup.confirm(actorContext(s), v.confirmation));
    });
}
