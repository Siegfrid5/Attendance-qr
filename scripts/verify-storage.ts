// Explicit hosted acceptance: isolated SQL schema and a uniquely named private bucket, never public migrations.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { withPostgresSchema } from '../tests/helpers/postgres.ts';
import { withRuntimeDatabase } from '../tests/helpers/runtime.ts';
import { phase4Fixture, services, actor, text, MEMBER, OTHER, IT, png, secret } from '../tests/helpers/phase4.ts';
import { createSupabaseStorage } from '../adapters/storage/supabase.adapter.ts';
import { createSupabaseAdapter } from '../adapters/database/supabase.adapter.ts';
import { createUploadService, cleanupStorage, storageReport } from '../core/storage/uploads.ts';
import { createPostCleanup } from '../core/storage/cleanup.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { assertPrivateSchema, assertInventory } from './database-privileges.ts';
import { dovetailObjects } from './migrate.ts';

export interface HostedAcceptanceContext {
 owner: import('../core/lib/db.ts').Database;
 runtime: import('../core/lib/db.ts').Database;
 fixture: Awaited<ReturnType<typeof phase4Fixture>>;
 storage: import('../adapters/storage/storage.interface.ts').StorageAdapter;
 check(name:string,operation:()=>Promise<void>):Promise<void>;
}
export interface HostedAcceptanceOptions {phase?:'phase4'|'phase5';extend?:(context:HostedAcceptanceContext)=>Promise<void>;}

export async function verifyHostedStorage(env: Record<string, string | undefined> = process.env,options:HostedAcceptanceOptions={}) {
    const phase=options.phase??'phase4';
    const url = env.SUPABASE_URL, key = env.SUPABASE_STORAGE_SECRET_KEY, direct = env.DATABASE_URL_DIRECT, pooled = env.DATABASE_URL;
    if (!url || !key?.startsWith('sb_secret_') || !direct || !pooled)
        throw new Error('Private Supabase API key, URL, direct owner and restricted pooler configuration are required');
    const ref = new URL(url).hostname.split('.')[0];
    if (ref !== env.SUPABASE_TEST_PROJECT_REF || new URL(direct).hostname !== 'db.' + ref + '.supabase.co' || new URL(pooled).username !== 'dovetail_runtime.' + ref || new URL(pooled).port !== '6543')
        throw new Error('Approved throwaway project and restricted pooler are required');
    const bucket = 'dovetail-'+(phase==='phase5'?'p5':'p4')+'-' + crypto.randomUUID(), path = resolve('.local', 'storage-recovery', bucket + '.json');
    const receipt = { version: 1, project: ref, bucket, createdAt: null as string | null, keys: [] as string[], status: 'pending' };
    const save = () => { mkdirSync(resolve('.local', 'storage-recovery'), { recursive: true }); writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 }); };
    save();
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n').filter(p => /\.(ts|tsx|css|html|sql|json|yml)$/.test(p) || p === 'bun.lock').sort();
    const hash = createHash('sha256');
    for (const file of files)
        hash.update(file + '\n').update(readFileSync(file));
    const fingerprint = hash.digest('hex');
    async function api(endpoint: string, init: RequestInit = {}) { return fetch(url + '/storage/v1/' + endpoint, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000), headers: { apikey: key!, 'content-type': 'application/json', ...init.headers } }); }
    const baseline = createPostgresAdapter({ url: direct });
    const publicSnapshot = () => baseline.execute(`SELECT (SELECT count(*)::text FROM public.accounts) AS accounts,(SELECT count(*)::text FROM public.posts) AS posts,(SELECT count(*)::text FROM public.versions) AS versions,(SELECT count(*)::text FROM public.modules) AS modules,(SELECT count(*)::text FROM public.logs) AS logs,(SELECT count(*)::text FROM public.sessions) AS sessions,(SELECT string_agg(hash,',' ORDER BY created_at) FROM public._dovetail_migrations) AS history,(SELECT string_agg(rolname,',' ORDER BY rolname) FROM pg_roles WHERE rolname LIKE 'dovetail_%') AS fixture_roles,(SELECT string_agg(nspname,',' ORDER BY nspname) FROM pg_namespace WHERE nspname LIKE 'dovetail_%') AS fixture_schemas,(SELECT string_agg(relname||':'||relrowsecurity::text,',' ORDER BY relname) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r') AS rls`);
    const before=await publicSnapshot(),[{serverVersion}]=await baseline.execute<{serverVersion:string}>("SELECT current_setting('server_version') AS \"serverVersion\""),startedAt=new Date().toISOString(),start=performance.now(),checks:string[]=[],timings:Array<{name:string;durationMs:number}>=[];
    let cacheEvidence: {
        object: string | null;
        signed: string | null;
        expiresWithinSeconds: number;
    } | null = null;
    let activeCheck = 'setup';
    const check=async(name:string,operation:()=>Promise<void>)=>{activeCheck=name;const at=performance.now();console.log('CHECK '+name);await operation();checks.push(name);timings.push({name,durationMs:Math.round(performance.now()-at)});console.log('PASS '+name);};
    let created = false, primary: unknown, activeSchema: string | undefined;
    try {
        await check('private bucket and enforced byte ceiling', async () => {
            const exists = await api('bucket/' + bucket);
            if (exists.ok)
                throw new Error('Refusing a pre-existing acceptance bucket');
            const response = await api('bucket', { method: 'POST', body: JSON.stringify({ id: bucket, name: bucket, public: false, file_size_limit: 1024 }) });
            assert(response.ok);
            created = true;
            const metadata = await (await api('bucket/' + bucket)).json() as {
                created_at: string;
                public: boolean;
                file_size_limit: number;
            };
            assert.equal(metadata.public, false);
            assert.equal(Number(metadata.file_size_limit), 1024);
            receipt.createdAt = metadata.created_at;
            save();
        });
        await withPostgresSchema(direct, phase==='phase5'?'dovetail_p5_hosted_':'dovetail_p4_hosted_', async (owner, schema) => {
            activeSchema = schema;
            const fixture = await phase4Fixture(owner), backend = createSupabaseStorage({ url, secretKey: key!, bucket });
            const register = (key: string) => {
                if (!receipt.keys.includes(key)) {
                    receipt.keys.push(key);
                    save();
                }
            };
            const storage = { ...backend, signUpload: async (key: string, expires: Date) => { register(key); return backend.signUpload(key, expires); }, copy: async (source: string, target: string, mime?: string) => { register(target); return backend.copy(source, target, mime); } };
            await withRuntimeDatabase(owner, async () => {
                const runtime = createSupabaseAdapter({ url: pooled, schema }), posts = services(runtime, fixture, storage), uploads = createUploadService({ database: runtime, ...fixture, storage, posts });
                try {
                    await check('isolated migration inventory, private grants and RLS', async () => { await assertPrivateSchema(owner, schema); await assertInventory(owner, schema, dovetailObjects); assert.equal((await owner.execute("SELECT count(*)::integer AS count FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r' AND relname<>'_dovetail_migrations' AND relrowsecurity", [schema]))[0].count, dovetailObjects.tables.length - 1); });
                    await check('restricted transaction pooler and unprepared parameterized queries', async () => { const [row] = await runtime.execute("SELECT current_user AS role,$1::text AS value,(SELECT count(*)::integer FROM pg_prepared_statements) AS prepared", ['phase4']); assert.equal(row.role, 'dovetail_runtime'); assert.equal(row.value, 'phase4'); assert.equal(row.prepared, 0); });
                    if(options.extend)await options.extend({owner,runtime,fixture,storage,check});
                    const fileInput = { dataType: 'image' as const, visibility: 'owner' as const };
                    let id = '', postUid = '', finalKey = '';
                    await check('signed staging upload and conservative two-copy reservation', async () => { const prepared = await uploads.prepare(actor(MEMBER), { module: 'news', input: fileInput }); id = prepared.id; assert.equal(prepared.reservedBytes, '2048'); const response = await fetch(prepared.capability.url, { method: prepared.capability.method, headers: { ...prepared.capability.headers, 'content-type': 'image/png' }, body: png, signal: AbortSignal.timeout(30000) }); assert(response.ok); });
                    await check('verified immutable publication and idempotent completion', async () => { const post = await uploads.complete(actor(MEMBER), id, 'image/png'); postUid = post.uid; finalKey = post.storageKey!; assert.equal((await uploads.complete(actor(MEMBER), id)).uid, postUid); assert.equal((await storage.inspect(finalKey))!.bytes, png.length); assert.equal((await storageReport(runtime)).chargedBytes, String(1024 + png.length)); });
                    await check('fresh authorization and private signed download', async () => {
                        await assert.rejects(() => posts.download(actor(OTHER), postUid));
                        const response = await fetch(await posts.download(actor(MEMBER), postUid), { signal: AbortSignal.timeout(30000) });
                        assert(response.ok);
                        const metadata = await storage.inspect(finalKey), expires = Date.parse(response.headers.get('expires') ?? ''), serverDate = Date.parse(response.headers.get('date') ?? '');
                        assert(/no-store/.test(metadata?.cacheControl ?? ''), 'Final object must retain no-store metadata');
                        assert(Number.isFinite(expires) && Number.isFinite(serverDate) && expires >= serverDate && expires - serverDate <= 60000, 'Signed response expiry must not extend beyond its short URL lifetime');
                        cacheEvidence = { object: metadata!.cacheControl ?? null, signed: response.headers.get('cache-control'), expiresWithinSeconds: Math.ceil((expires - serverDate) / 1000) };
                        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png);
                    });
                    await check('retained history survives replacement and can be restored', async () => { await posts.update(actor(MEMBER), postUid, '1', text()); const [version] = await posts.versions(actor(MEMBER), postUid); assert.equal((await posts.restoreVersion(actor(MEMBER), postUid, '2', version.id)).storageKey, finalKey); assert(await storage.inspect(finalKey)); });
                    await check('provider ceiling, mismatched type and quota rejection', async () => {
                        const rejected = await uploads.prepare(actor(MEMBER), { module: 'news', input: { dataType: 'pdf', visibility: 'module' } });
                        assert((await fetch(rejected.capability.url, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png, signal: AbortSignal.timeout(30000) })).ok);
                        await assert.rejects(() => uploads.complete(actor(MEMBER), rejected.id));
                        await assert.rejects(() => uploads.prepare(actor(MEMBER), { module: 'news', input: fileInput }));
                        // An independent capability verifies the provider's bucket ceiling itself.
                        const key = 'staging/' + crypto.randomUUID();
                        receipt.keys.push(key);
                        save();
                        const cap = await storage.signUpload(key, new Date(Date.now() + 7260000));
                        assert(!(await fetch(cap.url, { method: 'PUT', body: new Uint8Array(1025), signal: AbortSignal.timeout(30000) })).ok);
                    });
                    await check('IT preview purge retains logs and deletion accounting', async () => { await posts.delete(actor(MEMBER), postUid, '3'); const cleanup = createPostCleanup({ database: runtime, config: fixture.config, secret }); const preview = await cleanup.preview(actor(IT), { posts: [postUid] }); await cleanup.confirm(actor(IT), preview.confirmation); assert((await runtime.execute('SELECT id FROM logs WHERE target_uid=$1', [postUid])).length); assert.equal((await cleanupStorage({ database: runtime, storage, config: fixture.config })).processed, 0); });
                    await check('fixture expiry cleanup deletes objects and releases quota', async () => {
                        // Only this disposable fixture advances expiry. Removing the entire bucket below invalidates
                        // its still-live provider tokens; production cleanup always waits for real capability expiry.
                        const rows = await runtime.execute<{
                            staging_key: string;
                            final_key: string;
                        }>('SELECT staging_key,final_key FROM storage_objects');
                        receipt.keys.push(...rows.flatMap(r => [r.staging_key, r.final_key]).filter(Boolean));
                        receipt.keys = [...new Set(receipt.keys)];
                        save();
                        assert.equal((await runtime.execute('SELECT count(*)::integer AS count FROM posts'))[0].count, 0);
                        assert.equal((await runtime.execute('SELECT count(*)::integer AS count FROM versions'))[0].count, 0);
                        assert(BigInt((await storageReport(runtime)).chargedBytes) > 0n);
                        await owner.execute("UPDATE storage_objects SET created_at=clock_timestamp()-interval '2 days',capability_expires_at=clock_timestamp()-interval '1 second',lease_until=NULL");
                        const cleaned = await cleanupStorage({ database: runtime, storage, config: fixture.config });
                        assert.equal(cleaned.failures.length, 0);
                        assert.equal((await storageReport(runtime)).chargedBytes, '0');
                        for (const key of receipt.keys)
                            assert.equal(await storage.inspect(key), null);
                    });
                }
                finally {
                    await runtime.close();
                }
            });
        });
    }
    catch (error) {
        primary = error;
    }
    const cleanupErrors: unknown[] = [];
    try {
        if (created) {
            const response = await api('bucket/' + bucket), metadata = await response.json() as {
                created_at: string;
                public: boolean;
            };
            if (!response.ok || metadata.created_at !== receipt.createdAt || metadata.public !== false)
                throw new Error('Acceptance bucket identity changed');
            const discovered: string[] = [];
            for (const prefix of ['staging', 'files']) {
                const response = await api('object/list/' + bucket, { method: 'POST', body: JSON.stringify({ prefix, limit: 1000 }) });
                assert(response.ok);
                const rows = await response.json() as Array<{
                    name: string;
                }>;
                discovered.push(...rows.map(r => prefix + '/' + r.name));
            }
            assert(discovered.every(key => receipt.keys.includes(key)), 'Unregistered Storage objects block cleanup');
            if (receipt.keys.length)
                assert((await api('object/' + bucket, { method: 'DELETE', body: JSON.stringify({ prefixes: receipt.keys }) })).ok);
            assert((await api('bucket/' + bucket, { method: 'DELETE' })).ok);
            assert(!(await api('bucket/' + bucket)).ok);
            receipt.status = 'complete';
            save();
        }
        assert.deepEqual(await publicSnapshot(), before, 'Hosted public schema/data changed');
        if (activeSchema)
            assert.equal((await baseline.execute('SELECT count(*)::integer AS count FROM pg_namespace WHERE nspname=$1', [activeSchema]))[0].count, 0);
    }
    catch (error) {
        cleanupErrors.push(error);
    }
    finally {
        await baseline.close();
    }
    const report = { serverVersion,startedAt,finishedAt:new Date().toISOString(),timings,cacheEvidence, failedCheck: primary ? activeCheck : null, errorType: primary instanceof Error ? primary.name : null, project: ref, baseRevision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), sourceFingerprint: fingerprint, checks, pass: checks.length, fail: primary ? 1 : 0, cleanupErrors: cleanupErrors.length, durationMs: performance.now() - start, bucket: created ? receipt.status : 'not-created', dataApi: 'not-verified-in-this-run', hostedPublic: 'unchanged', receipt: path };
    writeFileSync(resolve('.local', phase+'-hosted.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
    if (primary || cleanupErrors.length)
        throw new AggregateError([...(primary ? [primary] : []), ...cleanupErrors], 'Hosted acceptance failed; private values withheld');
    return report;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await verifyHostedStorage();
    }
    catch {
        console.error('Hosted Storage acceptance failed; inspect the credential-free recovery receipt and sanitized report.');
        process.exitCode = 1;
    }
}
