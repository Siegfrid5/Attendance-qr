// Fresh authority for domain services; record ownership and business scope stay in each module.
import type { SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig } from '../lib/validate.ts';
import type { ModuleDefinition } from './registry.ts';
import type { Action } from '../rbac/reason-codes.ts';
import { ACTIONS } from '../rbac/reason-codes.ts';
import type { PolicyActor } from '../rbac/policy-engine.ts';
import { effectiveActions } from '../rbac/policy-engine.ts';
import { readSession } from '../session/stores/database.ts';
import { AuthorizationError } from '../errors/index.ts';
import { assertItAuthority } from '../auth/it-authority.ts';
export interface ActorContext {
    actorUid: string | null;
    sessionId?: string | null;
    ip?: string | null;
    operatorRef?: string | null;
}
export async function loadActor(tx: SqlExecutor, context: ActorContext, lock = false): Promise<PolicyActor | null> {
    if (context.actorUid === null)
        return null;
    const [actor] = await tx.execute<PolicyActor>('SELECT uid,role,subset,status FROM accounts WHERE uid=$1' + (lock ? ' FOR SHARE' : ''), [context.actorUid]);
    if (actor) {
        if (actor.role === 'IT') await assertItAuthority(tx, actor.uid, context.sessionId, context.operatorRef);
        return actor;
    }
    if (context.sessionId) {
        const session = await readSession(tx, context.sessionId);
        if (session?.valid && session.actorUid === context.actorUid && session.accountUid === null)
            return { uid: session.actorUid, role: 'view-only', status: 'active' };
    }
    throw new AuthorizationError('DENY_INVALID_ACTOR');
}
export async function checkModuleSession(tx: SqlExecutor, context: ActorContext, actor: PolicyActor, module: ModuleDefinition): Promise<void> {
    try {
        if (module.session || context.sessionId) {
            if (!context.sessionId)
                throw new AuthorizationError('DENY_INVALID_ACTOR');
            const session = await readSession(tx, context.sessionId);
            if (!session?.valid || session.actorUid !== actor.uid)
                throw new AuthorizationError('DENY_INACTIVE_ACTOR');
            const rules = module.session, now = new Date(session.now).getTime();
            if (rules?.authenticated && session.accountUid === null || rules?.maximumAgeSeconds && now - new Date(session.createdAt).getTime() >= rules.maximumAgeSeconds * 1000 || rules?.idleSeconds && (now - new Date(session.lastSeenAt).getTime() >= rules.idleSeconds * 1000 || BigInt(session.maximumIdleMs) >= BigInt(rules.idleSeconds) * 1000n))
                throw new AuthorizationError('DENY_INACTIVE_ACTOR');
        }
    } catch (error) { throw error; }
}
export async function authorizeModule(tx: SqlExecutor, context: ActorContext, module: ModuleDefinition, action: Action, config: DovetailConfig): Promise<PolicyActor | null> {
    try {
        if (!ACTIONS.includes(action)) throw new AuthorizationError('DENY_UNKNOWN_ACTION');
        const actor = await loadActor(tx, context, true);
        if (!actor) {
            if (context.sessionId || action !== 'view' || !module.publicRead || module.session
                || !effectiveActions({ role: 'view-only' }, module.id, config).includes('view')
                || module.permissions?.['view-only'] && !module.permissions['view-only'].includes('view'))
                throw new AuthorizationError('DENY_VISIBILITY');
            return null;
        }
        if (actor.status !== 'active') throw new AuthorizationError('DENY_INACTIVE_ACTOR');
        await checkModuleSession(tx, context, actor, module);
        if (!effectiveActions(actor, module.id, config).includes(action)
            || actor.role !== 'IT' && module.permissions?.[actor.role] && !module.permissions[actor.role]?.includes(action))
            throw new AuthorizationError('DENY_MISSING_GRANT');
        return actor;
    } catch (error) { throw error; }
}
