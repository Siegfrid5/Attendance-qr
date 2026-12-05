// Real-database races use barriers at injected I/O boundaries, never sleeps or retries.
import { test, expect } from 'bun:test';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import { withRuntimeDatabase, postgresTestTimeout } from '../helpers/runtime.ts';
import { phase4Fixture, services, actor, text, MEMBER, png, memoryStorage } from '../helpers/phase4.ts';
import { createUploadService, cleanupStorage } from '../../core/storage/uploads.ts';
import { PostConflictError, AuthorizationError, StorageQuotaError } from '../../core/errors/index.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw new Error('CI REQUIRES TEST_DATABASE_URL');
const integration = url ? test : test.skip;
const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
type Wait = <T>(promise: Promise<T>, event: string) => Promise<T>;
async function fixture(operation: (db: import('../../core/lib/db.ts').Database, other: import('../../core/lib/db.ts').Database, owner: import('../../core/lib/db.ts').Database, setup: Awaited<ReturnType<typeof phase4Fixture>>, wait: Wait) => Promise<void>) {
    const deadline = performance.now() + postgresTestTimeout * 0.95;
    const wait: Wait = async (promise, event) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Phase 4 barrier timed out: ' + event)), Math.max(0, deadline - performance.now())); })]);
        }
        finally {
            clearTimeout(timer);
        }
    };
    return withPostgresSchema(url!, 'dovetail_phase4_race_', async (owner, schema) => {
        const setup = await phase4Fixture(owner), connection = createFixtureConnection(owner, url!, schema);
        try {
            await withRuntimeDatabase(owner, (db, wrap) => operation(db, wrap(connection), owner, setup, wait));
        }
        finally {
            await connection.close();
        }
    });
}
integration('real Phase 4 race: concurrent revisions have one winner and persist on reconnect', () => fixture(async (db, other, _owner, setup) => {
    const first = services(db, setup), second = services(other, setup), post = await first.create(actor(MEMBER), 'news', text());
    const result = await Promise.allSettled([first.update(actor(MEMBER), post.uid, '1', text('one')), second.update(actor(MEMBER), post.uid, '1', text('two'))]);
    expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect((result.find(r => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(PostConflictError);
    expect((await second.get(actor(MEMBER), post.uid)).revision).toBe('2');
    expect(await second.versions(actor(MEMBER), post.uid)).toHaveLength(1);
    const reopened = createFixtureConnection(_owner, url!);
    try {
        await reopened.transaction(async (tx) => { await tx.execute('SET LOCAL ROLE dovetail_runtime'); expect((await tx.execute("SELECT revision::text AS revision FROM posts WHERE uid=$1", [post.uid]))[0].revision).toBe('2'); });
    }
    finally {
        await reopened.close();
    }
}), postgresTestTimeout);
integration('real Phase 4 race: committed permission change during promotion prevents attachment', () => fixture(async (db, other, _owner, setup, wait) => {
    const { storage, objects } = memoryStorage(), entered = gate(), release = gate(), gated = { ...storage, copy: async (a: string, b: string) => { entered.release(); await wait(release.promise, 'promotion release'); await storage.copy(a, b); } }, posts = services(db, setup, gated), uploads = createUploadService({ database: db, ...setup, storage: gated, posts });
    const prepared = await uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'module' } }), [row] = await db.execute<{
        staging_key: string;
    }>('SELECT staging_key FROM storage_objects WHERE id=$1', [prepared.id]);
    objects.set(row.staging_key, png);
    const completion = uploads.complete(actor(MEMBER), prepared.id).then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    try {
        await wait(Promise.race([entered.promise, completion.then(result => { throw result.error ?? new Error('Completion ended before promotion'); })]), 'promotion entry');
        await other.execute("UPDATE accounts SET role='view-only' WHERE uid=$1", [MEMBER]);
        release.release();
        const result = await wait(completion, 'completion settlement');
        expect(result.error).toBeInstanceOf(AuthorizationError);
        expect(await db.execute('SELECT uid FROM posts')).toEqual([]);
        expect((await db.execute("SELECT value::text AS value FROM uid_counter WHERE name='post'"))[0].value).toBe('0');
        expect((await db.execute('SELECT state FROM storage_objects WHERE id=$1', [prepared.id]))[0].state).toBe('verified');
    }
    finally {
        release.release();
        await completion;
    }
}), postgresTestTimeout);
integration('real Phase 4 race: quota reservations serialize independently across connections', () => fixture(async (db, other, _owner, setup) => {
    setup.config.limits.overrides.storage!.quotaBytes = 2048;
    const { storage } = memoryStorage(), a = createUploadService({ database: db, ...setup, storage, posts: services(db, setup, storage) }), b = createUploadService({ database: other, ...setup, storage, posts: services(other, setup, storage) }), intent = { module: 'news', input: { dataType: 'image' as const, visibility: 'module' as const } };
    const results = await Promise.allSettled([a.prepare(actor(MEMBER), intent), b.prepare(actor(MEMBER), intent)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(StorageQuotaError);
    expect((await db.execute('SELECT sum(charged_bytes)::text AS bytes FROM storage_objects'))[0].bytes).toBe('2048');
}), postgresTestTimeout);
integration('real Phase 4 race: active completion lease prevents cleanup and duplicate attachment', () => fixture(async (db, other, owner, setup, wait) => {
    const { storage, objects } = memoryStorage(), entered = gate(), release = gate(), gated = { ...storage, copy: async (a: string, b: string) => { entered.release(); await wait(release.promise, 'promotion release'); await storage.copy(a, b); } }, posts = services(db, setup, gated), uploads = createUploadService({ database: db, ...setup, storage: gated, posts });
    const prepared = await uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'image', visibility: 'module' } }), [row] = await db.execute<{
        staging_key: string;
    }>('SELECT staging_key FROM storage_objects WHERE id=$1', [prepared.id]);
    objects.set(row.staging_key, png);
    const completion = uploads.complete(actor(MEMBER), prepared.id).then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    try {
        await wait(Promise.race([entered.promise, completion.then(result => { throw result.error ?? new Error('Completion ended before promotion'); })]), 'promotion entry');
        await owner.execute("UPDATE storage_objects SET created_at=now()-interval '2 days',capability_expires_at=now()-interval '1 second' WHERE id=$1", [prepared.id]);
        expect((await cleanupStorage({ database: other, storage, config: setup.config })).processed).toBe(0);
        release.release();
        const result = await wait(completion, 'completion settlement');
        expect(result.error).toBeUndefined();
        const duplicate = await uploads.complete(actor(MEMBER), prepared.id);
        expect(duplicate.uid).toBe(result.value!.uid);
        expect(await db.execute('SELECT uid FROM posts')).toHaveLength(1);
    }
    finally {
        release.release();
        await completion;
    }
}), postgresTestTimeout);
