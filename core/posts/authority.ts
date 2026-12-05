// Fresh account/session authority shared by posts, uploads and cleanup.
import type { SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig } from '../lib/validate.ts';
import type { ModuleDefinition } from '../modules/registry.ts';
import type { Action } from '../rbac/reason-codes.ts';
import type { PolicyActor, PostResource } from '../rbac/policy-engine.ts';
import { evaluatePolicy } from '../rbac/policy-engine.ts';
import { checkModuleSession } from '../modules/authority.ts';
import type { ActorContext } from '../modules/authority.ts';
import type { Post } from './post.service.ts';
export { loadActor } from '../modules/authority.ts';
export type { ActorContext } from '../modules/authority.ts';
import { AuthorizationError } from '../errors/index.ts';
export async function checkAccess(tx: SqlExecutor, context: ActorContext, actor: PolicyActor | null, module: ModuleDefinition, action: Action, config: DovetailConfig, resource?: PostResource): Promise<void> {
    if (!module.dataTypes?.length) throw new AuthorizationError('DENY_INVALID_RESOURCE');
    if (!actor) return assertPostPolicy(context, actor, module, action, config, resource);
    await checkModuleSession(tx, context, actor, module);
    const creator = resource ? (await tx.execute<PolicyActor>('SELECT uid,role,status,subset FROM accounts WHERE uid=$1', [resource.creatorUid]))[0] : undefined;
    assertPostPolicy(context, actor, module, action, config, resource, creator);
}
function assertPostPolicy(context: ActorContext, actor: PolicyActor | null, module: ModuleDefinition, action: Action, config: DovetailConfig, resource?: PostResource, creator?: PolicyActor): void {
    if (!actor) {
        if (context.sessionId || context.actorUid !== null || action !== 'view' || !module.publicRead || resource?.visibility !== 'module' || !(Object.hasOwn(config.permissions.grants['view-only'] ?? {}, module.id) ? config.permissions.grants['view-only']?.[module.id] : config.permissions.grants['view-only']?.['*'])?.includes('view') || module.permissions && Object.hasOwn(module.permissions, 'view-only') && !module.permissions['view-only']?.includes('view') || module.session)
            throw new AuthorizationError('DENY_VISIBILITY');
        return;
    }
    const decision = evaluatePolicy({ actor, action, module: module.id, resource, creator }, config);
    if (!decision.allowed)
        throw new AuthorizationError(decision.reason);
    if (actor.role !== 'IT' && module.permissions && Object.hasOwn(module.permissions, actor.role) && !module.permissions[actor.role]?.includes(action))
        throw new AuthorizationError('DENY_MISSING_GRANT');
}

export async function filterPostList(tx: SqlExecutor, context: ActorContext, actor: PolicyActor | null, module: ModuleDefinition, config: DovetailConfig, rows: readonly Post[]): Promise<Post[]> {
    if (!rows.length) return [];
    if (actor) {
        try { await checkModuleSession(tx, context, actor, module); }
        catch (error) { if (error instanceof AuthorizationError) return []; throw error; }
    }
    const creators = actor ? await tx.execute<PolicyActor>('SELECT uid,role,status,subset FROM accounts WHERE uid = ANY($1::text[])', [[...new Set(rows.map(row => row.creatorUid))]]) : [];
    const byUid = new Map(creators.map(creator => [creator.uid, creator]));
    const allowed: Post[] = [];
    // ponytail: operation-local authority, O(N) rows; move filtering/pagination into SQL if row loading becomes the bottleneck.
    for (const row of rows) {
        const resource: PostResource = { kind: 'post', ...row };
        try {
            assertPostPolicy(context, actor, module, 'view', config, resource, byUid.get(row.creatorUid));
            if (row.deletedAt) {
                if (!actor) continue;
                assertPostPolicy(context, actor, module, 'update', config, resource, byUid.get(row.creatorUid));
            }
            allowed.push(row);
        } catch (error) { if (!(error instanceof AuthorizationError)) throw error; }
    }
    return allowed;
}
