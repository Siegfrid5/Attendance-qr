// IT reviews an exact, signed selection; confirmation cannot expand or replay it.
import type { Database } from '../lib/db.ts';
import type { DovetailConfig } from '../lib/validate.ts';
import type { ActorContext } from '../posts/authority.ts';
import type { Logger } from '../logging/logger.ts';
import { createLogger } from '../logging/logger.ts';
import { loadActor } from '../posts/authority.ts';
import { readPost, requireRevision } from '../posts/post.service.ts';
import { signCapability, verifyCapability } from '../lib/capabilities.ts';
import { resolveLimits } from '../lib/validate.ts';
import { markUnreferenced } from './uploads.ts';
import { AuthorizationError, CleanupConflictError, InputValidationError } from '../errors/index.ts';
import { readOverwatchPolicy } from '../auth/overwatch-policy.ts';
export interface CleanupSelection {
    posts?: string[];
    versions?: string[];
}
export interface CleanupManifest {
    installationId: string;
    authorityEpoch: string;
    managementAudience: string | null;
    sessionId: string | null;
    maximumRows: number;
    actor: string;
    expires: number;
    posts: Array<{
        uid: string;
        revision: string;
        versions: string[];
    }>;
    versions: Array<{
        id: string;
        postUid: string;
        revision: string;
    }>;
}
export function createPostCleanup({ database, config, secret, logger = createLogger({ database, config }), now = () => new Date() }: {
    database: Database;
    config: DovetailConfig;
    secret: string;
    logger?: Logger;
    now?: () => Date;
}) {
    async function it(tx: import('../lib/db.ts').SqlExecutor, context: ActorContext, module?: string) {
        const actor = await loadActor(tx, context, true);
        if (!actor || actor.role !== 'IT' || actor.status !== 'active')
            throw new AuthorizationError('DENY_PROTECTED_IT');
        if (context.sessionId) {
            const { readSession } = await import('../session/stores/database.ts');
            if (!(await readSession(tx, context.sessionId))?.valid)
                throw new AuthorizationError('DENY_INACTIVE_ACTOR');
        }
        if (module && config.permissions.cleanupModules !== null && !config.permissions.cleanupModules.includes(module))
            throw new AuthorizationError('DENY_MISSING_GRANT');
        return actor;
    }
    return {
        async candidates(context: ActorContext, batch = 100) {
            if (!Number.isInteger(batch) || batch < 1 || batch > 500)
                throw new InputValidationError('Cleanup batch must be 1-500');
            return database.transaction(async (tx) => {
                await it(tx, context);
                const scope = config.permissions.cleanupModules, depth = resolveLimits(config.limits).versions.historyDepth;
                const posts = await tx.execute<{
                    uid: string;
                    revision: string;
                }>("SELECT uid,revision::text AS revision FROM posts WHERE deleted_at IS NOT NULL AND ($2::text[] IS NULL OR module=ANY($2)) ORDER BY deleted_at,uid LIMIT $1", [batch, scope]);
                const versions = depth === null ? [] : await tx.execute<{
                    id: string;
                    postUid: string;
                }>(`SELECT id::text AS id,post_uid AS "postUid" FROM (SELECT v.id,v.post_uid,row_number() OVER(PARTITION BY v.post_uid ORDER BY v.id DESC) AS depth FROM versions v JOIN posts p ON p.uid=v.post_uid WHERE ($2::text[] IS NULL OR p.module=ANY($2))) ranked WHERE depth>$3 ORDER BY id LIMIT $1`, [batch, scope, depth]);
                return { posts, versions };
            });
        },
        async preview(context: ActorContext, selection: CleanupSelection, batch = 100) {
            if (!Number.isSafeInteger(batch) || batch < 1 || batch > 500)
                throw new InputValidationError('Cleanup batch must be 1-500');
            if (Object.keys(selection).some(k => !['posts', 'versions'].includes(k)))
                throw new InputValidationError('Invalid cleanup selection');
            const manifest = await database.transaction(async (tx) => {
                const actor = await it(tx, context), policy = await readOverwatchPolicy(tx);
                const result: CleanupManifest = { installationId: policy.installationId, authorityEpoch: policy.authorityEpoch, managementAudience: policy.managementAudience,
                    sessionId: context.sessionId ?? null, maximumRows: batch, actor: actor.uid, expires: now().getTime() + 300000, posts: [], versions: [] };
                for (const uid of [...new Set(selection.posts ?? [])].sort()) {
                    const post = await readPost(tx, uid);
                    await it(tx, context, post.module);
                    if (!post.deletedAt)
                        throw new CleanupConflictError('Post must be soft deleted before purge');
                    const versions = await tx.execute<{
                        id: string;
                    }>('SELECT id::text AS id FROM versions WHERE post_uid=$1 ORDER BY id', [uid]);
                    result.posts.push({ uid, revision: post.revision, versions: versions.map(v => v.id) });
                }
                for (const id of [...new Set(selection.versions ?? [])].sort()) {
                    const [version] = await tx.execute<{
                        postUid: string;
                    }>('SELECT post_uid AS "postUid" FROM versions WHERE id::text=$1', [id]);
                    if (!version)
                        throw new CleanupConflictError('Version no longer exists');
                    if (result.posts.some(p => p.uid === version.postUid))
                        throw new InputValidationError('A cascade version cannot also be selected separately');
                    const post = await readPost(tx, version.postUid);
                    await it(tx, context, post.module);
                    result.versions.push({ id, postUid: post.uid, revision: post.revision });
                }
                const [fileRows] = await tx.execute<{
                    count: number;
                }>("SELECT count(DISTINCT key)::integer AS count FROM (SELECT storage_key AS key FROM posts WHERE uid=ANY($1::text[]) AND storage_key IS NOT NULL UNION SELECT storage_key FROM versions WHERE (post_uid=ANY($1::text[]) OR id::text=ANY($2::text[])) AND storage_key IS NOT NULL) refs", [result.posts.map(p => p.uid), result.versions.map(v => v.id)]);
                const count = result.posts.length + result.versions.length + fileRows.count + result.posts.reduce((n, p) => n + 1 + p.versions.length, 0) + result.versions.length;
                if (!count || count > batch)
                    throw new CleanupConflictError('Selection exceeds cleanup row budget; prune versions first');
                return result;
            });
            return { manifest, confirmation: await signCapability(secret, 'dovetail:post-cleanup:v2', manifest) };
        },
        async confirm(context: ActorContext, confirmation: string) {
            const manifest = await verifyCapability<CleanupManifest>(secret, 'dovetail:post-cleanup:v2', confirmation);
            if (manifest.actor !== context.actorUid || !Number.isFinite(manifest.expires) || manifest.expires <= now().getTime() || manifest.expires > now().getTime() + 300000)
                throw new CleanupConflictError('Cleanup confirmation expired or actor mismatch');
            return logger.transaction(async (tx) => {
                await it(tx, context);
                const policy = await readOverwatchPolicy(tx);
                if (manifest.installationId !== policy.installationId || manifest.authorityEpoch !== policy.authorityEpoch ||
                    manifest.managementAudience !== policy.managementAudience || manifest.sessionId !== (context.sessionId ?? null))
                    throw new CleanupConflictError('Cleanup confirmation authority changed');
                // Same parent locking order as post updates and history restoration.
                const parents = [...new Set([...manifest.posts.map(p => p.uid), ...manifest.versions.map(v => v.postUid)])].sort();
                for (const uid of parents) {
                    const post = await readPost(tx, uid, true);
                    await it(tx, context, post.module);
                    const expected = manifest.posts.find(p => p.uid === uid)?.revision ?? manifest.versions.find(v => v.postUid === uid)!.revision;
                    requireRevision(post, expected);
                }
                for (const post of manifest.posts) {
                    const actual = await readPost(tx, post.uid);
                    if (!actual.deletedAt)
                        throw new CleanupConflictError('Purge target is no longer deleted');
                    const rows = await tx.execute<{
                        id: string;
                    }>('SELECT id::text AS id FROM versions WHERE post_uid=$1 ORDER BY id', [post.uid]);
                    if (JSON.stringify(rows.map(v => v.id)) !== JSON.stringify(post.versions))
                        throw new CleanupConflictError('Purge version selection changed');
                }
                for (const version of manifest.versions) {
                    const found = await tx.execute('SELECT 1 FROM versions WHERE id::text=$1 AND post_uid=$2', [version.id, version.postUid]);
                    if (!found.length)
                        throw new CleanupConflictError('Cleanup confirmation was already used or version changed');
                }
                const keys = (await tx.execute<{
                    key: string;
                }>("SELECT storage_key AS key FROM posts WHERE uid=ANY($1::text[]) AND storage_key IS NOT NULL UNION SELECT storage_key AS key FROM versions WHERE (post_uid=ANY($1::text[]) OR id::text=ANY($2::text[])) AND storage_key IS NOT NULL", [manifest.posts.map(p => p.uid), manifest.versions.map(v => v.id)])).map(row => row.key);
                const cost = manifest.posts.reduce((n, p) => n + 1 + p.versions.length, 0) + manifest.versions.length + manifest.posts.length + manifest.versions.length + keys.length;
                if (!Number.isInteger(manifest.maximumRows) || manifest.maximumRows < 1 || manifest.maximumRows > 500 || cost > manifest.maximumRows)
                    throw new CleanupConflictError('Cleanup row budget changed');
                for (const version of manifest.versions) {
                    await tx.execute('DELETE FROM versions WHERE id::text=$1', [version.id]);
                    await tx.audit({ kind: 'maintenance', actorUid: context.actorUid, actorRole: 'IT', action: 'version_pruned', targetUid: version.id, outcome: 'success', sessionId: context.sessionId, ip: context.ip });
                }
                for (const post of manifest.posts) {
                    await tx.execute('DELETE FROM posts WHERE uid=$1', [post.uid]);
                    await tx.audit({ kind: 'maintenance', actorUid: context.actorUid, actorRole: 'IT', action: 'post_purged', targetUid: post.uid, outcome: 'success', sessionId: context.sessionId, ip: context.ip });
                }
                await markUnreferenced(tx, keys);
                return { posts: manifest.posts.length, versions: manifest.versions.length + manifest.posts.reduce((n, p) => n + p.versions.length, 0) };
            });
        },
    };
}
