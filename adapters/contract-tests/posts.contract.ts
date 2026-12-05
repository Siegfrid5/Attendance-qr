// These assertions run unchanged in embedded and real Postgres as the restricted runtime.
import { expect } from 'bun:test';
import type { Database } from '../../core/lib/db.ts';
import { createPostService } from '../../core/posts/post.service.ts';
import { createUploadService, cleanupStorage, storageReport } from '../../core/storage/uploads.ts';
import { createPostCleanup } from '../../core/storage/cleanup.ts';
import { createLocalStorage } from '../storage/local.adapter.ts';
import { phase4Fixture, services, actor, text, IT, ADMIN, MEMBER, OTHER, VIEW, secret, png, memoryStorage, registry } from '../../tests/helpers/phase4.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { rejected } from './accounts.contract.ts';
import { PostConflictError, AuthorizationError, StorageQuotaError, StorageError } from '../../core/errors/index.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grantRuntime } from '../../scripts/database-admin.ts';
import { phase5Fixture } from '../../tests/helpers/phase5.ts';
import { createRuntime } from '../../server/runtime.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import type { ActorContext } from '../../core/posts/authority.ts';

export async function runPostListBatchContract(owner: Database): Promise<void> {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async (db): Promise<void> => {
        const sessions = createRuntime({ ...fixture, database: db }).forRequest('127.0.0.1').sessions;
        const contexts = new Map<string, ActorContext>();
        for (const uid of [MEMBER, OTHER, ADMIN, VIEW, IT]) {
            const [account] = await owner.execute<{ hash: string }>('SELECT password_hash AS hash FROM accounts WHERE uid=$1', [uid]);
            const issued = await sessions.issueAuthenticated({ accountUid: uid, verifiedPasswordHash: account.hash, channel: uid === IT ? 'overwatch' : 'normal' });
            contexts.set(uid, { actorUid: uid, sessionId: issued.session.id });
        }
        const guest = await sessions.issueGuest();
        if (!guest.actor || !guest.session) throw new Error('Guest fixture required');
        const anonymous = { actorUid: null }, member = contexts.get(MEMBER)!;
        let queries: string[] = [];
        const counted: Database = { ...db, transaction: operation => db.transaction(tx => operation({ ...tx,
            execute: async <Row extends object>(sql: string, args?: unknown[]): Promise<Row[]> => { queries.push(sql); return tx.execute<Row>(sql, args); },
        })) };
        const posts = createPostService({ ...fixture, database: counted });
        queries = [];
        expect(await posts.list({ actorUid: MEMBER, sessionId: 'invalid' }, 'news')).toEqual({ posts: [], total: 0 });
        expect(queries).toHaveLength(2);
        await rejected(posts.list({ actorUid: 'missing-account' }, 'news'), AuthorizationError);
        for (const size of [50, 500, 2000]) {
            await owner.execute(`INSERT INTO posts(uid,creator_uid,module,data_type,data,visibility,created_at)
                SELECT 'batch-'||lpad(g::text,6,'0'),CASE WHEN g%2=0 THEN $1 ELSE $2 END,'news','string',to_jsonb('value-'||g::text),
                CASE WHEN g%3=0 THEN 'owner' WHEN g%3=1 THEN 'members' ELSE 'module' END,'2026-01-01'::timestamptz
                FROM generate_series($3::integer,$4::integer) g`, [MEMBER, OTHER, size === 50 ? 1 : size === 500 ? 51 : 501, size]);
            queries = [];
            const result = await posts.list(member, 'news', { limit: 50 });
            expect(queries).toHaveLength(4);
            expect(queries.filter(sql => sql.includes('uid = ANY'))).toHaveLength(1);
            expect(result.total).toBe(size - Math.floor((size + 3) / 6));
            expect(result.posts.every(row => row.creatorUid === MEMBER || row.visibility !== 'owner')).toBe(true);
        }
        const first = await posts.list(member, 'news', { limit: 1 });
        expect(first.posts.map(row => row.uid)).toEqual(['batch-000001']);
        expect((await posts.list(member, 'news', { offset: 1, limit: 1 })).posts.map(row => row.uid)).toEqual(['batch-000002']);
        expect(await posts.list(member, 'news', { offset: 9999 })).toEqual({ posts: [], total: first.total });
        for (const options of [{ limit: 0 }, { limit: 101 }, { offset: -1 }]) await rejected(posts.list(member, 'news', options));
        expect((await posts.list(contexts.get(ADMIN)!, 'news')).total).toBe(2000);
        expect((await posts.list(contexts.get(VIEW)!, 'news')).total).toBe(667);
        expect((await posts.list({ actorUid: guest.actor.uid, sessionId: guest.session.id }, 'news')).total).toBe(667);
        queries = [];
        expect((await posts.list(anonymous, 'news')).total).toBe(667);
        expect(queries).toHaveLength(1);
        queries = [];
        expect((await posts.list({ actorUid: MEMBER }, 'news')).total).toBe(first.total);
        expect(queries).toHaveLength(3);
        const noCross = createPostService({ ...fixture, database: db, config: { ...fixture.config, permissions: { ...fixture.config.permissions, membersViewOtherMembers: false } } });
        expect((await noCross.list(member, 'news')).total).toBe(1000);
        const definition = fixture.registry.get('news');
        for (const change of [{ publicRead: false }, { session: {} }]) {
            const variant = createPostService({ ...fixture, database: db, registry: createModuleRegistry([{ ...definition, ...change }]) });
            expect(await variant.list(anonymous, 'news')).toEqual({ posts: [], total: 0 });
        }
        for (const permissions of [{ member: [] }, { member: undefined }]) {
            const variant = createPostService({ ...fixture, database: db, registry: createModuleRegistry([{ ...definition, permissions }]) });
            expect(await variant.list(member, 'news')).toEqual({ posts: [], total: 0 });
        }
        await owner.execute("UPDATE accounts SET role='admin' WHERE uid=$1", [OTHER]);
        expect((await posts.list(member, 'news')).total).toBe(1000);
        await owner.execute("UPDATE accounts SET role='member',status='suspended' WHERE uid=$1", [OTHER]);
        expect((await posts.list(member, 'news')).total).toBe(first.total);
        await owner.execute("UPDATE accounts SET status='active' WHERE uid=$1", [OTHER]);
        await owner.execute("UPDATE posts SET deleted_at=clock_timestamp() WHERE uid IN ('batch-000002','batch-000005')");
        expect((await posts.list(member, 'news')).total).toBe(first.total - 2);
        expect((await posts.list(member, 'news', { includeDeleted: true })).total).toBe(first.total - 1);
        expect((await posts.list(contexts.get(VIEW)!, 'news', { includeDeleted: true })).total).toBe(665);
        fixture.config.roles.subsets.reader = { grants: { news: ['view'] } };
        await owner.execute("UPDATE accounts SET subset='reader' WHERE uid=$1", [ADMIN]);
        const subsetPosts = createPostService({ ...fixture, database: db });
        expect((await subsetPosts.list(contexts.get(ADMIN)!, 'news', { includeDeleted: true })).total).toBe(1998);
        const [before] = await owner.execute<{ n: number }>("SELECT count(*)::integer AS n FROM logs WHERE actor_uid=$1 AND action='listed'", [IT]);
        expect((await posts.list(contexts.get(IT)!, 'news', { includeDeleted: true })).total).toBe(2000);
        const [after] = await owner.execute<{ n: number }>("SELECT count(*)::integer AS n FROM logs WHERE actor_uid=$1 AND action='listed'", [IT]);
        expect(after.n - before.n).toBe(1);
        expect(await posts.list(contexts.get(IT)!, 'landing')).toEqual({ posts: [], total: 0 });
        const [emptyAudit] = await owner.execute<{ n: number }>("SELECT count(*)::integer AS n FROM logs WHERE actor_uid=$1 AND action='listed'", [IT]);
        expect(emptyAudit.n - after.n).toBe(1);
        for (const needle of ['uid = ANY', 'INSERT INTO logs']) {
            const failing: Database = { ...db, transaction: operation => db.transaction(tx => operation({ ...tx, execute: async (sql, args) => {
                if (sql.includes(needle)) throw new Error('Injected batch/audit failure'); return tx.execute(sql, args);
            } })) };
            await rejected(createPostService({ ...fixture, database: failing }).list(needle === 'uid = ANY' ? member : contexts.get(IT)!, 'news'));
        }
        await owner.execute("UPDATE accounts SET status='suspended' WHERE uid=$1", [MEMBER]);
        expect(await posts.list(member, 'news')).toEqual({ posts: [], total: 0 });
        await owner.execute("UPDATE accounts SET status='active' WHERE uid=$1", [MEMBER]);
        await owner.execute("UPDATE sessions SET created_at=clock_timestamp()-interval '10 seconds' WHERE id=$1", [member.sessionId]);
        const tight = createPostService({ ...fixture, database: db, registry: createModuleRegistry([{ ...definition, session: { maximumAgeSeconds: 1 } }]) });
        expect(await tight.list(member, 'news')).toEqual({ posts: [], total: 0 });
        await owner.execute("UPDATE sessions SET idle_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [member.sessionId]);
        expect(await posts.list(member, 'news')).toEqual({ posts: [], total: 0 });
        await owner.execute("UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '1 minute' WHERE id=$1", [member.sessionId]);
        await owner.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE id=$1', [member.sessionId]);
        queries = [];
        expect(await posts.list(member, 'news')).toEqual({ posts: [], total: 0 });
        expect(queries.some(sql => sql.includes('uid = ANY'))).toBe(false);
        await owner.execute("INSERT INTO posts(uid,creator_uid,module,data_type,data,visibility) VALUES ('view-owned',$1,'news','string','\"historical\"'::jsonb,'owner')", [VIEW]);
        expect((await posts.list(contexts.get(VIEW)!, 'news')).posts.some(row => row.uid === 'view-owned')).toBe(false);
        expect((await posts.list(contexts.get(VIEW)!, 'news', { offset: 665 })).posts.map(row => row.uid)).toEqual(['view-owned']);
    });
}
export async function runPostContract(owner: Database) {
    const fixture = await phase4Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const posts = services(db, fixture), context = actor(MEMBER);
        for (const bad of [{ dataType: 'integer' as const, data: Infinity, visibility: 'module' as const }, { ...text(), module: 'forged' }])
            await rejected(posts.create(context, 'news', bad));
        await rejected(posts.create(actor(VIEW), 'news', text()), AuthorizationError, 'DENY_READ_ONLY');
        expect((await db.execute("SELECT value::text AS value FROM uid_counter WHERE name='post'"))[0].value).toBe('0');
        const post = await posts.create(context, 'news', text('first', 'owner'));
        expect(post.uid).toBe(MEMBER + '::000001');
        expect(post.revision).toBe('1');
        await rejected(posts.get(actor(OTHER), post.uid));
        expect((await posts.get(actor(ADMIN), post.uid)).data).toBe('first');
        expect((await posts.get(actor(IT), post.uid)).data).toBe('first');
        expect((await db.execute("SELECT event_class,event_kind FROM logs WHERE actor_uid=$1 AND action='viewed' AND module='news'", [IT]))[0]).toEqual({ event_class: 'mandatory', event_kind: 'it_action' });
        const publicPost = await posts.create(context, 'news', text('public'));
        expect((await posts.get(actor(null), publicPost.uid)).data).toBe('public');
        await rejected(posts.versions(actor(null), publicPost.uid));
        expect((await posts.list(actor(OTHER), 'news', { limit: 1 })).total).toBe(1);
        expect((await posts.list(context, 'news', { limit: 1 })).total).toBe(2);
        const updated = await posts.update(context, post.uid, '1', text('second', 'owner'));
        expect(updated.revision).toBe('2');
        expect(updated.uid).toBe(post.uid);
        expect(updated.creatorUid).toBe(MEMBER);
        await rejected(posts.update(context, post.uid, '1', text('stale')), PostConflictError);
        await rejected(posts.versions(actor(OTHER), post.uid));
        await rejected(posts.versions(actor(VIEW), publicPost.uid));
        const versions = await posts.versions(context, post.uid);
        expect(versions).toHaveLength(1);
        expect(versions[0].snapshot.data).toBe('first');
        const restored = await posts.restoreVersion(context, post.uid, '2', versions[0].id);
        expect(restored.data).toBe('first');
        expect(restored.revision).toBe('3');
        expect(await posts.versions(context, post.uid)).toHaveLength(2);
        const deleted = await posts.delete(context, post.uid, '3');
        expect(deleted.deletedAt).not.toBeNull();
        await rejected(posts.get(context, post.uid));
        expect((await posts.list(context, 'news')).total).toBe(1);
        const revived = await posts.restore(context, post.uid, '4');
        expect(revived.revision).toBe('5');
        expect(revived.deletedAt).toBeNull();
        const denied = services(db, { ...fixture, registry: registry() });
        await owner.execute("UPDATE accounts SET status='suspended' WHERE uid=$1", [MEMBER]);
        await rejected(denied.update(context, post.uid, '5', text('denied')), AuthorizationError);
        await owner.execute("UPDATE accounts SET status='active' WHERE uid=$1", [MEMBER]);
        // An unavailable module cannot silently use stale database metadata.
        const { createModuleRegistry } = await import('../../core/modules/registry.ts');
        await rejected(createPostService({ database: db, config: fixture.config, registry: createModuleRegistry([]) }).get(context, post.uid));
        expect((await db.execute("SELECT count(*)::integer AS count FROM logs WHERE event_class='mandatory' AND module='news'"))[0].count).toBeGreaterThan(0);
    });
}
export async function runPostRollbackContract(owner: Database) {
    const fixture = await phase4Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const failing: Database = { ...db, transaction: operation => db.transaction(tx => operation({ ...tx, execute: async (sql, args) => {
                    if (sql.startsWith('INSERT INTO logs'))
                        throw new Error('Injected audit failure');
                    return tx.execute(sql, args);
                } })) };
        await rejected(services(failing, fixture).create(actor(MEMBER), 'news', text()));
        expect(await db.execute('SELECT uid FROM posts')).toEqual([]);
        expect((await db.execute("SELECT value::text AS value FROM uid_counter WHERE name='post'"))[0].value).toBe('0');
        const posts = services(db, fixture), post = await posts.create(actor(MEMBER), 'news', text());
        await rejected(services(failing, fixture).update(actor(MEMBER), post.uid, '1', text('rolled back')));
        expect((await posts.get(actor(MEMBER), post.uid)).revision).toBe('1');
        expect(await posts.versions(actor(MEMBER), post.uid)).toEqual([]);
    });
}
export async function runPostCleanupContract(owner: Database) {
    const fixture = await phase4Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const posts = services(db, fixture), context = actor(MEMBER), it = actor(IT), cleanup = createPostCleanup({ database: db, config: fixture.config, secret });
        const post = await posts.create(context, 'news', text());
        await rejected(cleanup.preview(it, { posts: [post.uid] }));
        await posts.update(context, post.uid, '1', text('new'));
        await posts.delete(context, post.uid, '2');
        await rejected(cleanup.preview(actor(ADMIN), { posts: [post.uid] }));
        await rejected(cleanup.preview(it, { posts: [post.uid] }, 1));
        const [old] = await posts.versions(context, post.uid), selected = await cleanup.preview(it, { versions: [old.id] });
        await rejected(cleanup.confirm(it, selected.confirmation + 'x'));
        await cleanup.confirm(it, selected.confirmation);
        await rejected(cleanup.confirm(it, selected.confirmation));
        const restricted = createPostCleanup({ database: db, config: { ...fixture.config, permissions: { ...fixture.config.permissions, cleanupModules: [] } }, secret });
        await rejected(restricted.preview(it, { posts: [post.uid] }), AuthorizationError);
        const preview = await cleanup.preview(it, { posts: [post.uid] });
        await rejected(cleanup.confirm(actor(ADMIN), preview.confirmation));
        const expired = createPostCleanup({ database: db, config: fixture.config, secret, now: () => new Date(Date.now() + 600000) });
        await rejected(expired.confirm(it, preview.confirmation));
        await posts.restore(context, post.uid, '3');
        await rejected(cleanup.confirm(it, preview.confirmation));
        await posts.delete(context, post.uid, '4');
        const final = await cleanup.preview(it, { posts: [post.uid] });
        expect((await cleanup.confirm(it, final.confirmation)).posts).toBe(1);
        await rejected(cleanup.confirm(it, final.confirmation));
        expect(await db.execute('SELECT * FROM posts')).toEqual([]);
        expect(await db.execute('SELECT * FROM versions')).toEqual([]);
        expect((await db.execute("SELECT count(*)::integer AS count FROM logs WHERE target_uid=$1", [post.uid]))[0].count).toBeGreaterThan(0);
    });
}
export async function runStorageContract(owner: Database) {
    const fixture = await phase4Fixture(owner), root = await mkdtemp(join(tmpdir(), 'dovetail-contract-'));
    try {
        await withRuntimeDatabase(owner, async (db) => {
            const storage = createLocalStorage({ root, secret, maximumBytes: 1024 }), posts = services(db, fixture, storage), uploads = createUploadService({ database: db, ...fixture, storage, posts });
            const prepared = await uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'owner' } });
            expect(prepared.reservedBytes).toBe('2048');
            expect((await storage.handle(new Request(prepared.capability.url, { method: 'PUT', body: png }))).status).toBe(201);
            const post = await uploads.complete(actor(MEMBER), prepared.id);
            expect(post.dataType).toBe('image');
            expect((await uploads.complete(actor(MEMBER), prepared.id)).uid).toBe(post.uid);
            await rejected(posts.download(actor(OTHER), post.uid));
            const download = await posts.download(actor(MEMBER), post.uid);
            expect(new Uint8Array(await (await storage.handle(new Request(download))).arrayBuffer())).toEqual(png);
            const row = (await db.execute<{
                staging_key: string;
                final_key: string;
                charged_bytes: string;
            }>('SELECT staging_key,final_key,charged_bytes::text FROM storage_objects WHERE id=$1', [prepared.id]))[0];
            expect(row.staging_key).not.toBe(row.final_key);
            expect(BigInt(row.charged_bytes)).toBe(1024n + BigInt(png.length));
            await posts.update(actor(MEMBER), post.uid, '1', text('text now'));
            expect(await storage.inspect(row.final_key)).not.toBeNull();
            const [version] = await posts.versions(actor(MEMBER), post.uid);
            expect(new Uint8Array(await (await storage.handle(new Request(await posts.downloadVersion(actor(MEMBER), post.uid, version.id)))).arrayBuffer())).toEqual(png);
            await rejected(posts.downloadVersion(actor(VIEW), post.uid, version.id));
            const restored = await posts.restoreVersion(actor(MEMBER), post.uid, '2', version.id);
            expect(restored.storageKey).toBe(row.final_key);
            expect((await cleanupStorage({ database: db, storage, config: fixture.config })).processed).toBe(0);
            await owner.execute("UPDATE storage_objects SET capability_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [prepared.id]);
            await cleanupStorage({ database: db, storage, config: fixture.config });
            expect(await storage.inspect(row.staging_key)).toBeNull();
            expect((await storageReport(db)).chargedBytes).toBe(String(png.length));
            const deleted = await posts.delete(actor(MEMBER), post.uid, '3'), cleanup = createPostCleanup({ database: db, config: fixture.config, secret });
            const preview = await cleanup.preview(actor(IT), { posts: [deleted.uid] });
            await cleanup.confirm(actor(IT), preview.confirmation);
            const broken = { ...storage, delete: async () => { throw new Error('Injected deletion failure'); } };
            expect((await cleanupStorage({ database: db, storage: broken, config: fixture.config })).failures).toEqual([prepared.id]);
            expect((await storageReport(db)).chargedBytes).toBe(String(png.length));
            await cleanupStorage({ database: db, storage, config: fixture.config });
            expect((await storageReport(db)).chargedBytes).toBe('0');
            expect(await storage.inspect(row.final_key)).toBeNull();
        });
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
}
export async function runUploadRecoveryContract(owner: Database) {
    const fixture = await phase4Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const { storage, objects } = memoryStorage(), posts = services(db, fixture, storage), lost = { ...storage, copy: async (a: string, b: string) => { await storage.copy(a, b); throw new Error('Injected lost response'); } }, uploads = createUploadService({ database: db, ...fixture, storage: lost, posts });
        const prepared = await uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'module' } }), [row] = await db.execute<{
            staging_key: string;
        }>('SELECT staging_key FROM storage_objects WHERE id=$1', [prepared.id]);
        objects.set(row.staging_key, png);
        const post = await uploads.complete(actor(MEMBER), prepared.id);
        expect(post.storageKey).not.toBeNull();
        const pending = await uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'module' } });
        await rejected(uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'module' } }), StorageQuotaError);
        await rejected(uploads.complete(actor(MEMBER), pending.id));
        const [pendingRow] = await db.execute<{
            staging_key: string;
        }>('SELECT staging_key FROM storage_objects WHERE id=$1', [pending.id]);
        objects.set(pendingRow.staging_key, png);
        const interrupted = createUploadService({ database: db, ...fixture, storage: { ...storage, copy: async () => { throw new Error('Injected interrupted promotion'); } }, posts });
        await rejected(interrupted.complete(actor(MEMBER), pending.id));
        expect((await db.execute("SELECT state FROM storage_objects WHERE id=$1", [pending.id]))[0].state).toBe('checking');
        await owner.execute("UPDATE storage_objects SET created_at=clock_timestamp()-interval '2 days',capability_expires_at=clock_timestamp()-interval '1 second',lease_until=NULL WHERE id=$1", [pending.id]);
        await cleanupStorage({ database: db, storage, config: fixture.config });
        expect((await db.execute('SELECT state FROM storage_objects WHERE id=$1', [pending.id]))[0].state).toBe('deleted');
        await db.execute("INSERT INTO storage_objects(id,actor_uid,module,intent,data_type,visibility,final_key,state,stage_present,capability_expires_at) VALUES ('legacy',$1,'news','legacy','image','owner','legacy/file','unreconciled',0,now())", [MEMBER]);
        await rejected(uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'module' } }), StorageQuotaError);
    });
}
export async function runUploadLifecycleContract(owner: Database): Promise<void> {
    const fixture = await phase4Fixture(owner);
    fixture.config.limits.overrides.storage!.quotaBytes = 8192;
    await withRuntimeDatabase(owner, async (db): Promise<void> => {
        const { storage, objects } = memoryStorage(), posts = services(db, fixture, storage);
        const uploads = createUploadService({ database: db, ...fixture, storage, posts });
        const failedAttachment = createUploadService({ database: db, ...fixture, storage, posts: {
            ...posts,
            create: async (): Promise<never> => { throw new Error('Injected private attachment failure'); },
            update: async (): Promise<never> => { throw new Error('Injected private attachment failure'); },
        } });
        const input = { dataType: 'image' as const, visibility: 'module' as const };
        let post: Awaited<ReturnType<typeof posts.create>> | undefined;
        for (const operation of ['create', 'update']) {
            const prepared = await uploads.prepare(actor(MEMBER), { module: 'news', input,
                ...(operation === 'update' ? { targetUid: post!.uid, expectedRevision: post!.revision } : {}) });
            const [row] = await db.execute<{ staging_key: string }>('SELECT staging_key FROM storage_objects WHERE id=$1', [prepared.id]);
            objects.set(row.staging_key, png);
            expect((await rejected(failedAttachment.complete(actor(MEMBER), prepared.id))).message).toBe('Injected private attachment failure');
            expect(await db.execute('SELECT state,lease_until IS NULL AS released,error FROM storage_objects WHERE id=$1', [prepared.id]))
                .toEqual([{ state: 'verified', released: true, error: 'Completion failed; retry or clean the intent' }]);
            post = await uploads.complete(actor(MEMBER), prepared.id);
            expect(post.revision).toBe(operation === 'create' ? '1' : '2');
        }
        const abandoned = await uploads.prepare(actor(MEMBER), { module: 'news', input });
        const [row] = await db.execute<{ staging_key: string; final_key: string }>('SELECT staging_key,final_key FROM storage_objects WHERE id=$1', [abandoned.id]);
        objects.set(row.staging_key, png);
        await rejected(failedAttachment.complete(actor(MEMBER), abandoned.id));
        await owner.execute("UPDATE storage_objects SET created_at=clock_timestamp()-interval '2 days',capability_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [abandoned.id]);
        let enter!: () => void, release!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
        let first = true;
        const cleaning = cleanupStorage({ database: db, config: fixture.config, storage: {
            ...storage, delete: async (key: string): Promise<void> => {
                if (first) { first = false; enter(); await gate; }
                await storage.delete(key);
            },
        } });
        try {
            await Promise.race([entered, cleaning.then((): never => { throw new Error('Cleanup ended before deletion barrier'); })]);
            expect(await db.execute('SELECT state FROM storage_objects WHERE id=$1', [abandoned.id])).toEqual([{ state: 'delete_pending' }]);
            await rejected(posts.create(actor(MEMBER), 'news', { ...input, uploadId: abandoned.id }), StorageError);
            await rejected(uploads.complete(actor(MEMBER), abandoned.id), StorageError);
            release();
            expect(await cleaning).toEqual({ processed: 1, deleted: 1, failures: [] });
            expect(objects.has(row.final_key)).toBe(false);
            expect(objects.has(post!.storageKey!)).toBe(true);
            expect(await db.execute('SELECT uid FROM posts')).toHaveLength(1);
            expect(await db.execute('SELECT state,charged_bytes::text FROM storage_objects WHERE id=$1', [abandoned.id]))
                .toEqual([{ state: 'deleted', charged_bytes: '0' }]);
        } finally { release(); await cleaning; }
    });
}
export async function runRuntimeRefreshContract(owner: Database) {
    await phase4Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        await owner.execute('REVOKE ALL ON storage_objects FROM dovetail_runtime');
        await rejected(db.execute('SELECT * FROM storage_objects'));
        const before = await owner.execute("SELECT md5(COALESCE(rolpassword,'')) AS password_fingerprint,rolsuper,rolcreaterole,rolinherit FROM pg_authid WHERE rolname='dovetail_runtime'").catch(() => []);
        // The persistent fixture administrator retains ADMIN, and delegates it only to this disposable schema owner.
        const { fixtureRoles, quoteIdentifier } = await import('../../tests/helpers/fixture-roles.ts');
        const [{ name }] = await owner.execute<{
            name: string;
        }>('SELECT current_user AS name');
        await fixtureRoles(owner).administrator.execute('GRANT dovetail_runtime TO ' + quoteIdentifier(name) + ' WITH ADMIN TRUE, SET TRUE, INHERIT FALSE');
        await grantRuntime(owner);
        await grantRuntime(owner);
        expect(await db.execute('SELECT * FROM storage_objects')).toEqual([]);
        if (before.length)
            expect(await owner.execute("SELECT md5(COALESCE(rolpassword,'')) AS password_fingerprint,rolsuper,rolcreaterole,rolinherit FROM pg_authid WHERE rolname='dovetail_runtime'")).toEqual(before);
        await rejected(db.execute('SELECT * FROM _dovetail_migrations'));
        await rejected(db.execute('TRUNCATE storage_objects'));
    });
}
import { readMigrationFiles } from '../../core/lib/db.ts';
import { migrationsFolder, applyMigrations } from '../../scripts/migrate.ts';
export async function runPostUpgradeContract(db: Database) {
    const migrations = readMigrationFiles({ migrationsFolder });
    await db.transaction(async (tx) => {
        await tx.execute('CREATE TABLE _dovetail_migrations(hash text PRIMARY KEY,created_at bigint NOT NULL UNIQUE)');
        for (const migration of migrations.slice(0, 5)) {
            for (const statement of migration.sql)
                if (statement.trim())
                    await tx.execute(statement);
            await tx.execute('INSERT INTO _dovetail_migrations(hash,created_at) VALUES ($1,$2)', [migration.hash, String(migration.folderMillis)]);
        }
        await tx.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ($1,'IT','$argon2id$fixture','IT')", [IT]);
        await tx.execute("INSERT INTO modules(id,name,route) VALUES ('news','News','/news')");
        await tx.execute("INSERT INTO posts(uid,creator_uid,module,data_type,storage_key) VALUES ('legacy-post',$1,'news','image','legacy/current.png')", [IT]);
        await tx.execute("INSERT INTO versions(post_uid,actor_uid,snapshot) VALUES ('legacy-post',$1,$2::jsonb)", [IT, JSON.stringify({ storageKey: 'legacy/history.png', dataType: 'image' })]);
    });
    await applyMigrations(db);
    expect((await db.execute('SELECT revision::text AS revision,storage_key FROM posts'))[0]).toEqual({ revision: '1', storage_key: 'legacy/current.png' });
    expect((await db.execute('SELECT storage_key FROM versions'))[0].storage_key).toBe('legacy/history.png');
    expect((await db.execute('SELECT state,charged_bytes FROM storage_objects ORDER BY final_key'))).toEqual([{ state: 'unreconciled', charged_bytes: null }, { state: 'unreconciled', charged_bytes: null }]);
    await applyMigrations(db);
    expect(await db.execute('SELECT id FROM storage_objects')).toHaveLength(2);
}
