// Post content and history mutate in one transaction with revision checks and mandatory audits.
import type { Database, SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig } from '../lib/validate.ts';
import type { ModuleRegistry } from '../modules/registry.ts';
import type { ActorContext } from './authority.ts';
import type { PostInput } from './content.ts';
import type { StorageAdapter } from '../../adapters/storage/storage.interface.ts';
import type { Logger, LoggerTransaction } from '../logging/logger.ts';
import { createLogger } from '../logging/logger.ts';
import { validateContent } from './content.ts';
import { loadActor, checkAccess, filterPostList } from './authority.ts';
import { createPostUid } from '../uid/post-uid.ts';
import { validateConfig } from '../lib/validate.ts';
import { checkUploadAuthority } from '../storage/upload-authority.ts';
import type { UploadAuthority } from '../storage/upload-authority.ts';
import { AuthorizationError, PostNotFoundError, PostConflictError, InputValidationError, StorageError } from '../errors/index.ts';
export type { PostInput } from './content.ts';
export type { ActorContext } from './authority.ts';
export interface Post {
    uid: string;
    creatorUid: string;
    module: string;
    revision: string;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    data: number | string | null;
    storageKey: string | null;
    dataType: PostInput['dataType'];
    mimeType: string | null;
    visibility: PostInput['visibility'];
}
export interface PostVersion {
    id: string;
    postUid: string;
    actorUid: string;
    createdAt: string;
    snapshot: Post;
    storageKey: string | null;
}
export interface ConflictResult {
    expectedRevision: string;
    actualRevision: string;
}
export interface PostServiceOptions {
    database: Database;
    config: DovetailConfig;
    registry: ModuleRegistry;
    storage?: StorageAdapter;
    logger?: Logger;
}
const fields = 'uid,creator_uid AS "creatorUid",module,revision::text AS revision,created_at::text AS "createdAt",updated_at::text AS "updatedAt",deleted_at::text AS "deletedAt",data,storage_key AS "storageKey",data_type AS "dataType",mime_type AS "mimeType",visibility';
export async function readPost(tx: SqlExecutor, uid: string, lock = false): Promise<Post> {
    const [post] = await tx.execute<Post>('SELECT ' + fields + ' FROM posts WHERE uid=$1' + (lock ? ' FOR UPDATE' : ''), [uid]);
    if (!post)
        throw new PostNotFoundError('Post not found');
    return post;
}
export const postResource = (post: Post) => ({ kind: 'post' as const, ...post });
export function requireRevision(post: Post, expected: string) {
    if (typeof expected !== 'string' || !/^[1-9][0-9]*$/.test(expected))
        throw new InputValidationError('expectedRevision must be a positive decimal string');
    if (post.revision !== expected)
        throw new PostConflictError(expected, post.revision);
}
export function createPostService({ database, config, registry, storage, logger = createLogger({ database, config }) }: PostServiceOptions) {
    config = validateConfig(config);
    async function run<T>(context: ActorContext, operation: (tx: LoggerTransaction) => Promise<T>): Promise<T> {
        try {
            return await logger.transaction(operation);
        }
        catch (error) {
            if (error instanceof AuthorizationError)
                await logger.transaction(async (tx) => {
                    const actor = context.actorUid ? (await tx.execute<{
                        role: import('../lib/validate.ts').Role;
                    }>('SELECT role FROM accounts WHERE uid=$1', [context.actorUid]))[0] : undefined;
                    return tx.audit({ kind: 'permission_denial', actorRole: actor?.role, actorUid: context.actorUid, action: 'post_denied', outcome: 'denied', sessionId: context.sessionId, ip: context.ip });
                });
            throw error;
        }
    }
    async function payload(tx: SqlExecutor, context: ActorContext, module: string, input: PostInput, intent: 'create' | 'update', target?: Post) {
        if (!input.uploadId)
            return { data: input.data, storageKey: null, mimeType: null };
        const [file] = await tx.execute<UploadAuthority & {
            finalKey: string;
            mimeType: string;
            actorUid: string;
            module: string;
            intent: string;
            targetUid: string | null;
            expectedRevision: string | null;
            dataType: string;
            visibility: string;
            state: string;
        }>(`SELECT it_installation_id AS "itInstallationId",it_audience AS "itAudience",it_authority_epoch::text AS "itAuthorityEpoch",it_session_id AS "itSessionId",final_key AS "finalKey",mime_type AS "mimeType",actor_uid AS "actorUid",module,intent,target_uid AS "targetUid",expected_revision AS "expectedRevision",data_type AS "dataType",visibility,state FROM storage_objects WHERE id=$1 FOR UPDATE`, [input.uploadId]);
        if (!file || file.state !== 'verified' || file.actorUid !== context.actorUid || file.module !== module || file.intent !== intent || file.targetUid !== (target?.uid ?? null) || file.expectedRevision !== (target?.revision ?? null) || file.dataType !== input.dataType || file.visibility !== input.visibility)
            throw new StorageError('Upload intent is unavailable or does not match this post');
        await checkUploadAuthority(tx, context, file);
        return { data: null, storageKey: file.finalKey, mimeType: file.mimeType };
    }
    async function snapshot(tx: SqlExecutor, post: Post, actorUid: string) { await tx.execute('INSERT INTO versions(post_uid,actor_uid,snapshot,storage_key) VALUES ($1,$2,$3::jsonb,$4)', [post.uid, actorUid, JSON.stringify(post), post.storageKey]); }
    async function audit(tx: LoggerTransaction, context: ActorContext, role: import('../lib/validate.ts').Role, post: Post, action: string) { await tx.audit({ kind: 'post_mutation', actorUid: context.actorUid, actorRole: role, action, module: post.module, targetUid: post.uid, outcome: 'success', sessionId: context.sessionId, ip: context.ip }); }
    async function attach(tx: SqlExecutor, input: PostInput, post: Post) {
        if (input.uploadId)
            await tx.execute("UPDATE storage_objects SET state='attached',lease_until=NULL,attached_post=$2 WHERE id=$1", [input.uploadId, post.uid]);
    }
    const service = {
        async create(context: ActorContext, moduleId: string, input: PostInput): Promise<Post> {
            return run(context, async (tx) => {
                const module = registry.get(moduleId), actor = await loadActor(tx, context, true);
                await checkAccess(tx, context, actor, module, 'create', config);
                const value = await validateContent(module, input), file = await payload(tx, context, moduleId, value, 'create');
                const uid = await createPostUid({ creatorUid: actor!.uid, counter: tx, config: config.uid });
                await tx.execute('INSERT INTO posts(uid,creator_uid,module,data_type,data,storage_key,mime_type,visibility) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)', [uid, actor!.uid, moduleId, value.dataType, file.data == null ? null : JSON.stringify(file.data), file.storageKey, file.mimeType, value.visibility]);
                const post = await readPost(tx, uid);
                await attach(tx, value, post);
                await audit(tx, context, actor!.role, post, 'created');
                return post;
            });
        },
        async get(context: ActorContext, uid: string, { includeDeleted = false }: {
            includeDeleted?: boolean;
        } = {}): Promise<Post> {
            return run(context, async (tx) => {
                const post = await readPost(tx, uid), actor = await loadActor(tx, context);
                await checkAccess(tx, context, actor, registry.get(post.module), 'view', config, postResource(post));
                if (post.deletedAt) {
                    if (!includeDeleted || !actor)
                        throw new PostNotFoundError('Post not found');
                    await checkAccess(tx, context, actor, registry.get(post.module), 'update', config, postResource(post));
                }
                if (actor?.role === 'IT')
                    await tx.audit({ kind: 'read', actorUid: actor.uid, actorRole: actor.role, action: 'viewed', module: post.module, targetUid: post.uid, outcome: 'success', sessionId: context.sessionId, ip: context.ip });
                return post;
            });
        },
        async list(context: ActorContext, moduleId: string, { offset = 0, limit = 50, includeDeleted = false }: {
            includeDeleted?:boolean;
            offset?: number;
            limit?: number;
        } = {}): Promise<{
            posts: Post[];
            total: number;
        }> {
            if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
                throw new InputValidationError('Invalid post pagination');
            return run(context, async (tx) => {
                const module = registry.get(moduleId);
                if (!module.dataTypes.length) throw new AuthorizationError('DENY_INVALID_RESOURCE');
                const actor = await loadActor(tx, context), rows = await tx.execute<Post>('SELECT ' + fields + ' FROM posts WHERE module=$1 AND ($2::boolean OR deleted_at IS NULL) ORDER BY created_at,uid', [moduleId,includeDeleted]);
                const allowed = await filterPostList(tx, context, actor, module, config, rows);
                if (actor?.role === 'IT')
                    await tx.audit({ kind: 'read', actorUid: actor.uid, actorRole: actor.role, action: 'listed', module: moduleId, outcome: 'success', sessionId: context.sessionId, ip: context.ip });
                return { posts: allowed.slice(offset, offset + limit), total: allowed.length };
            });
        },
        async update(context: ActorContext, uid: string, expectedRevision: string, input: PostInput): Promise<Post> {
            return run(context, async (tx) => {
                const actor = await loadActor(tx, context, true), post = await readPost(tx, uid, true), module = registry.get(post.module);
                await checkAccess(tx, context, actor, module, 'update', config, postResource(post));
                requireRevision(post, expectedRevision);
                if (post.deletedAt)
                    throw new InputValidationError('Restore the post before editing');
                const value = await validateContent(module, input), file = await payload(tx, context, module.id, value, 'update', post);
                await snapshot(tx, post, actor!.uid);
                await tx.execute('UPDATE posts SET data=$2::jsonb,storage_key=$3,data_type=$4,mime_type=$5,visibility=$6,revision=revision+1,updated_at=clock_timestamp() WHERE uid=$1', [uid, file.data == null ? null : JSON.stringify(file.data), file.storageKey, value.dataType, file.mimeType, value.visibility]);
                const result = await readPost(tx, uid);
                await attach(tx, value, result);
                await audit(tx, context, actor!.role, result, 'updated');
                return result;
            });
        },
        async delete(context: ActorContext, uid: string, expectedRevision: string): Promise<Post> { return changeDeletion(context, uid, expectedRevision, true); },
        async restore(context: ActorContext, uid: string, expectedRevision: string): Promise<Post> { return changeDeletion(context, uid, expectedRevision, false); },
        async versions(context: ActorContext, uid: string): Promise<PostVersion[]> {
            return run(context, async (tx) => {
                const post = await readPost(tx, uid), actor = await loadActor(tx, context);
                if (!actor)
                    throw new AuthorizationError('DENY_READ_ONLY');
                await editor(tx, context, actor, post);
                if (actor.role === 'IT')
                    await tx.audit({ kind: 'read', actorUid: actor.uid, actorRole: actor.role, action: 'history_viewed', module: post.module, targetUid: post.uid, outcome: 'success', sessionId: context.sessionId, ip: context.ip });
                return tx.execute<PostVersion>('SELECT id::text AS id,post_uid AS "postUid",actor_uid AS "actorUid",created_at::text AS "createdAt",snapshot,storage_key AS "storageKey" FROM versions WHERE post_uid=$1 ORDER BY id DESC', [uid]);
            });
        },
        async restoreVersion(context: ActorContext, uid: string, expectedRevision: string, versionId: string): Promise<Post> {
            return run(context, async (tx) => {
                const actor = await loadActor(tx, context, true), post = await readPost(tx, uid, true);
                if (!actor)
                    throw new AuthorizationError('DENY_READ_ONLY');
                await editor(tx, context, actor, post);
                requireRevision(post, expectedRevision);
                const [version] = await tx.execute<{
                    snapshot: Post;
                    storageKey: string | null;
                }>('SELECT snapshot,storage_key AS "storageKey" FROM versions WHERE id::text=$1 AND post_uid=$2', [versionId, uid]);
                if (!version)
                    throw new PostNotFoundError('Version not found');
                const old = version.snapshot, module = registry.get(post.module);
                const input = await validateContent(module, { dataType: old.dataType, ...(version.storageKey ? { uploadId: 'retained' } : { data: old.data as string | number }), visibility: old.visibility });
                if (version.storageKey) {
                    const [file] = await tx.execute<{
                        state: string;
                        bytes: string | null;
                    }>('SELECT state,actual_bytes::text AS bytes FROM storage_objects WHERE final_key=$1 FOR UPDATE', [version.storageKey]);
                    if (!file || file.state !== 'attached' || file.bytes === null || BigInt(file.bytes) > BigInt(module.maximumBytes))
                        throw new StorageError('Historical file is unavailable or exceeds current module limits');
                }
                await snapshot(tx, post, actor.uid);
                await tx.execute('UPDATE posts SET data=$2::jsonb,storage_key=$3,data_type=$4,mime_type=$5,visibility=$6,deleted_at=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE uid=$1', [uid, version.storageKey ? null : JSON.stringify(input.data), version.storageKey, input.dataType, old.mimeType, input.visibility]);
                const result = await readPost(tx, uid);
                await audit(tx, context, actor.role, result, 'version_restored');
                return result;
            });
        },
        async downloadVersion(context: ActorContext, uid: string, versionId: string): Promise<string> {
            const version = (await service.versions(context, uid)).find(item => item.id === versionId);
            if (!version?.storageKey || !storage)
                throw new StorageError('Version has no downloadable file');
            return storage.signDownload(version.storageKey, new Date(Date.now() + 60000));
        },
        async download(context: ActorContext, uid: string): Promise<string> {
            const post = await service.get(context, uid);
            if (!post.storageKey || !storage)
                throw new StorageError('Post has no downloadable file');
            return storage.signDownload(post.storageKey, new Date(Date.now() + 60000));
        },
    };
    async function editor(tx: SqlExecutor, context: ActorContext, actor: NonNullable<Awaited<ReturnType<typeof loadActor>>>, post: Post) { const module = registry.get(post.module); await checkAccess(tx, context, actor, module, 'view', config, postResource(post)); await checkAccess(tx, context, actor, module, 'update', config, postResource(post)); }
    async function changeDeletion(context: ActorContext, uid: string, expected: string, deleted: boolean): Promise<Post> {
        return run(context, async (tx) => {
            const actor = await loadActor(tx, context, true), post = await readPost(tx, uid, true);
            await checkAccess(tx, context, actor, registry.get(post.module), deleted ? 'delete' : 'update', config, postResource(post));
            requireRevision(post, expected);
            if (Boolean(post.deletedAt) === deleted)
                throw new InputValidationError(deleted ? 'Post is already deleted' : 'Post is not deleted');
            await snapshot(tx, post, actor!.uid);
            await tx.execute('UPDATE posts SET deleted_at=' + (deleted ? 'clock_timestamp()' : 'NULL') + ',revision=revision+1,updated_at=clock_timestamp() WHERE uid=$1', [uid]);
            const result = await readPost(tx, uid);
            await audit(tx, context, actor!.role, result, deleted ? 'deleted' : 'restored');
            return result;
        });
    }
    return service;
}
export type PostService = ReturnType<typeof createPostService>;
