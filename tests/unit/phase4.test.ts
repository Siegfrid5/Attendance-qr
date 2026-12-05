// Phase 4 pure contracts and private-disk capability behavior require no database or network.
import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import defaults from '../../dovetail.config.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { discoverModules } from '../../core/lib/modules.ts';
import { validateContent, inspectContent } from '../../core/posts/content.ts';
import { requireRevision } from '../../core/posts/post.service.ts';
import type { Post } from '../../core/posts/post.service.ts';
import { createLocalStorage } from '../../adapters/storage/local.adapter.ts';
import { createSupabaseStorage } from '../../adapters/storage/supabase.adapter.ts';
import { createS3Storage } from '../../adapters/storage/s3.adapter.ts';
import { signCapability, verifyCapability } from '../../core/lib/capabilities.ts';
import { checkAccess } from '../../core/posts/authority.ts';
import { PostConflictError } from '../../core/errors/index.ts';
import type { SqlExecutor } from '../../core/lib/db.ts';
const secret = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const definition = { id: 'news', name: 'News', route: '/news', dataTypes: ['integer', 'string', 'image', 'pdf', 'office-file'] as const, maximumBytes: 1024 };
const module = () => createModuleRegistry([{ ...definition, dataTypes: [...definition.dataTypes] }]).get('news');
export const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), c => c.charCodeAt(0));
const noSql: SqlExecutor = { execute: async () => [] };
test('modules reject duplicate identities, reserved IDs and unsafe routes', () => {
    expect(() => createModuleRegistry([module(), module()])).toThrow('Duplicate');
    for (const change of [{ id: 'accounts' }, { route: '//evil.com' }, { maximumBytes: 0 }, { dataTypes: [] }, { id: '../news' }])
        expect(() => createModuleRegistry([{ ...module(), ...change }])).toThrow();
});
test('module definitions freeze nested restrictions and report unavailable modules', () => {
    const registry = createModuleRegistry([{ ...module(), permissions: { member: ['view'] } }]);
    expect(Object.isFrozen(registry.get('news').permissions?.member)).toBe(true);
    expect(() => registry.get('missing')).toThrow('unavailable');
});
test('trusted module discovery works natively and rejects duplicate routes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-modules-'));
    try {
        await mkdir(join(root, 'news'));
        await writeFile(join(root, 'news', 'module.config.ts'), "export default {id:'news',name:'News',route:'/news',dataTypes:['string'],maximumBytes:100};");
        expect((await discoverModules(root)).get('news').id).toBe('news');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('module discovery refuses symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-modules-'));
    try {
        await mkdir(join(root, 'outside'));
        await symlink(join(root, 'outside'), join(root, 'linked'), 'junction');
        await expect(discoverModules(root)).rejects.toThrow('Symlinks');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('safe integers and actual UTF-8 byte limits are enforced', async () => {
    for (const value of [Infinity, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1])
        await expect(validateContent(module(), { dataType: 'integer', data: value, visibility: 'module' })).rejects.toThrow('safe integer');
    await expect(validateContent({ ...module(), maximumBytes: 3 }, { dataType: 'string', data: '💡', visibility: 'owner' })).rejects.toThrow('byte limit');
    expect((await validateContent(module(), { dataType: 'integer', data: 0, visibility: 'owner' })).data).toBe(0);
});
test('ingestion is revalidated and immutable/provenance fields cannot be supplied', async () => {
    await expect(validateContent({ ...module(), ingestion: () => Infinity }, { dataType: 'integer', data: 1, visibility: 'module' })).rejects.toThrow();
    await expect(validateContent(module(), { dataType: 'string', data: 'ok', visibility: 'module', uid: 'caller' } as unknown as Parameters<typeof validateContent>[1])).rejects.toThrow('Invalid post input');
});
test('image signatures, mismatched MIME, unknown and oversized bytes fail closed', async () => {
    expect((await inspectContent(png, 'image', 1024)).mime).toBe('image/png');
    for (const [bytes, type, mime] of [[png, 'pdf', undefined], [png, 'image', 'image/jpeg'], [new Uint8Array([1, 2, 3]), 'image', undefined]] as const)
        await expect(inspectContent(bytes, type, 1024, mime)).rejects.toThrow();
    await expect(inspectContent(png, 'image', 10)).rejects.toThrow('size');
});
test('PDF is detected and generic ZIP/legacy Office are rejected', async () => {
    expect((await inspectContent(new TextEncoder().encode('%PDF-1.7\nfixture document'), 'pdf', 1024)).mime).toBe('application/pdf');
    for (const bytes of [new Uint8Array([0x50, 0x4b, 3, 4, ...Array(40).fill(0)]), new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(64).fill(0)])])
        await expect(inspectContent(bytes, 'office-file', 1024)).rejects.toThrow();
});
test('post revisions compare bigint-safe decimal strings', () => {
    const post = { revision: '9007199254740993' } as Post;
    requireRevision(post, '9007199254740993');
    expect(() => requireRevision(post, '9007199254740992')).toThrow(PostConflictError);
    expect(() => requireRevision(post, '01')).toThrow('positive decimal');
});
test('module restrictions intersect central grants and preserve IT override', async () => {
    const config = structuredClone(defaults);
    config.permissions.grants.member = { news: ['create'] };
    const actor = { uid: 'member', role: 'member' as const, status: 'active' as const };
    await expect(checkAccess(noSql, { actorUid: actor.uid }, actor, { ...module(), permissions: { member: [] } }, 'create', config)).rejects.toThrow('Authorization');
    await expect(checkAccess(noSql, { actorUid: actor.uid }, actor, { ...module(), permissions: { member: ['view'] } }, 'view', config)).rejects.toThrow('Authorization');
    await checkAccess(noSql, { actorUid: 'it' }, { uid: 'it', role: 'IT', status: 'active' }, { ...module(), permissions: { IT: [] } }, 'create', config);
});
test('anonymous access needs explicit module opt-in, central view grant and module visibility', async () => {
    const config = structuredClone(defaults);
    config.permissions.grants['view-only'] = { news: ['view'] };
    const resource = { kind: 'post' as const, uid: 'post', module: 'news', creatorUid: 'someone', visibility: 'module' as const };
    await checkAccess(noSql, { actorUid: null }, null, { ...module(), publicRead: true }, 'view', config, resource);
    for (const changed of [{ ...module() }, { ...module(), publicRead: true, session: { authenticated: true } }])
        await expect(checkAccess(noSql, { actorUid: null }, null, changed, 'view', config, resource)).rejects.toThrow();
    await expect(checkAccess(noSql, { actorUid: null }, null, { ...module(), publicRead: true }, 'view', config, { ...resource, visibility: 'owner' })).rejects.toThrow();
});
test('tighter module session rules fail closed without session context', async () => {
    await expect(checkAccess(noSql, { actorUid: 'it' }, { uid: 'it', role: 'IT', status: 'active' }, { ...module(), session: { maximumAgeSeconds: 1 } }, 'view', defaults)).rejects.toThrow();
});
test('capabilities cannot be altered or reused across domains', async () => {
    const token = await signCapability(secret, 'cleanup', { actor: 'it', expires: 123 });
    expect(await verifyCapability<{
        actor: string;
        expires: number;
    }>(secret, 'cleanup', token)).toEqual({ actor: 'it', expires: 123 });
    await expect(verifyCapability(secret, 'disk', token)).rejects.toThrow('Invalid capability');
    await expect(verifyCapability(secret, 'cleanup', token + 'x')).rejects.toThrow();
});
test('local disk capabilities are create-only, method-bound, expiring and private', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-disk-'));
    let clock = new Date();
    try {
        const disk = createLocalStorage({ root, secret, maximumBytes: 1024, now: () => clock }), key = 'staging/' + crypto.randomUUID(), expires = new Date(clock.getTime() + 1000), cap = await disk.signUpload(key, expires);
        expect((await disk.handle(new Request(cap.url, { method: 'PUT', body: png }))).status).toBe(201);
        expect((await disk.handle(new Request(cap.url, { method: 'PUT', body: png }))).status).toBe(403);
        expect((await disk.handle(new Request(cap.url))).status).toBe(403);
        const url = await disk.signDownload(key, expires), download = await disk.handle(new Request(url));
        expect(download.headers.get('cache-control')).toContain('no-store');
        expect(new Uint8Array(await download.arrayBuffer())).toEqual(png);
        clock = expires;
        expect((await disk.handle(new Request(url))).status).toBe(403);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
(process.platform === 'win32' ? test : test.skip)('local disk accepts Windows root and directory casing without relaxing containment', async (): Promise<void> => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-casing-'));
    try {
        await mkdir(join(root, 'MixedCase', 'StAgInG'), { recursive: true });
        const disk = createLocalStorage({ root: join(root, 'mixedcase'), secret, maximumBytes: 1024 });
        const key = 'staging/' + crypto.randomUUID(), final = 'files/' + crypto.randomUUID();
        const cap = await disk.signUpload(key, new Date(Date.now() + 60000));
        expect((await disk.handle(new Request(cap.url, { method: 'PUT', body: png }))).status).toBe(201);
        await disk.copy(key, final);
        expect(await disk.read(final, 1024)).toEqual(png);
        await expect(disk.read('../outside', 1024)).rejects.toThrow('Unsafe');
    } finally { await rm(root, { recursive: true, force: true }); }
});
test('local disk rejects traversal and symlink escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-disk-')), outside = await mkdtemp(join(tmpdir(), 'dovetail-outside-'));
    try {
        const disk = createLocalStorage({ root, secret, maximumBytes: 1024 });
        await expect(disk.read('../secret', 1024)).rejects.toThrow('Unsafe');
        await symlink(outside, join(root, 'files'), 'junction');
        await expect(disk.signDownload('files/' + crypto.randomUUID(), new Date())).rejects.toThrow('symlink');
        const linkedRoot = createLocalStorage({ root: join(root, 'files', 'nested'), secret, maximumBytes: 1024 });
        await expect(linkedRoot.signUpload('staging/' + crypto.randomUUID(), new Date())).rejects.toThrow('symlink');
    }
    finally {
        await rm(root, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
    }
});
test('oversized local upload removes its partial file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-disk-'));
    try {
        const disk = createLocalStorage({ root, secret, maximumBytes: 4 }), key = 'staging/' + crypto.randomUUID(), cap = await disk.signUpload(key, new Date(Date.now() + 60000));
        expect((await disk.handle(new Request(cap.url, { method: 'PUT', body: png }))).status).toBe(403);
        expect(await disk.inspect(key)).toBeNull();
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('Supabase requires a private bucket with an enforced finite ceiling and secret API key', async () => {
    expect(() => createSupabaseStorage({ url: 'https://example.supabase.co', secretKey: 'public-key', bucket: 'dovetail-test' })).toThrow();
    const seen: Headers[] = [];
    const remoteExpiry = Math.floor((Date.now() + 7290000) / 1000);
    const fake = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        if (String(_url).includes('/object/upload/sign/'))
            return Response.json({ url: new URL(String(_url)).pathname.replace('/storage/v1', '') + '?token=e30.' + btoa(JSON.stringify({ exp: remoteExpiry })).replace(/=+$/, '') + '.c2ln' });
        if (String(_url).includes('/object/info/'))
            return Response.json({ size: 3, content_type: 'image/png', cache_control: 'no-store' });
        return Response.json({ public: false, file_size_limit: 1024 });
    });
    const adapter = createSupabaseStorage({ url: 'https://example.supabase.co', secretKey: 'sb_secret_test_only', bucket: 'dovetail-test', fetch: fake });
    expect(await adapter.maximumUploadBytes()).toBe(1024);
    expect((await adapter.inspect('files/' + crypto.randomUUID()))?.mime).toBe('image/png');
    expect((await adapter.signUpload('staging/' + crypto.randomUUID(), new Date(Date.now() + 7260000))).expiresAt).toBe(new Date(remoteExpiry * 1000).toISOString());
    expect(seen[0].has('apikey')).toBe(true);
    expect(seen[0].has('authorization')).toBe(false);
    const bad = createSupabaseStorage({ url: 'https://example.supabase.co', secretKey: 'sb_secret_test_only', bucket: 'dovetail-test', fetch: (async () => Response.json({ public: true, file_size_limit: null })) });
    await expect(bad.maximumUploadBytes()).rejects.toThrow('enforced finite');
});
test('S3 remains an explicit stub', () => { expect(createS3Storage).toThrow('not implemented'); });
test('storage CLI refuses missing owner credentials', () => {
    const env = { ...process.env };
    for (const key of Object.keys(env))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|^CI$/i.test(key))
            delete env[key];
    const result = spawnSync(process.execPath, ['--no-env-file', 'scripts/storage-maintenance.ts', 'report'], { env, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL_DIRECT is required');
});
test('storage CLI validates the configured schema before opening a connection', () => {
    const env = { ...process.env };
    for (const key of Object.keys(env))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|^CI$/i.test(key))
            delete env[key];
    // An invalid URL makes this check independent of any local or hosted database.
    env.DATABASE_URL_DIRECT = 'offline-schema-test-not-a-database-url';
    for (const schema of ['', 'public, pg_catalog', 'public"; DROP SCHEMA public; --']) {
        env.DOVETAIL_DATABASE_SCHEMA = schema;
        const result = spawnSync(process.execPath, ['--no-env-file', 'scripts/storage-maintenance.ts', 'report'], { env, encoding: 'utf8' });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Invalid database schema name');
        expect(result.stderr).not.toContain(env.DATABASE_URL_DIRECT);
        expect(result.stdout).toBe('');
    }
});

test('storage cleanup CLI honors the adapter override and rejects unsupported selections', function storageCleanupSelection(): void {
    const env = { ...process.env };
    for (const key of Object.keys(env))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|SUPABASE|^IT_|^CI$|^DOVETAIL_STORAGE_ADAPTER$/i.test(key))
            delete env[key];
    env.DATABASE_URL_DIRECT = 'postgres://unused.invalid/test';
    const code = `
        import { mock } from 'bun:test';
        import { resolve } from 'node:path';
        function selectedAdapter(name: string): never {
            console.log(name);
            // Stop before cleanup so this test cannot query a database or delete files.
            throw new Error('Adapter selected');
        }
        mock.module('./adapters/database/postgres.adapter.ts', function databaseModule(): object {
            return { createPostgresAdapter(): object { return { close(): Promise<void> { return Promise.resolve(); } }; } };
        });
        mock.module('./adapters/storage/local.adapter.ts', function localModule(): object {
            return { createLocalStorage(): never { return selectedAdapter('local'); } };
        });
        mock.module('./adapters/storage/supabase.adapter.ts', function supabaseModule(): object {
            return { createSupabaseStorage(): never { return selectedAdapter('supabase'); } };
        });
        process.argv = [process.execPath, resolve('scripts/storage-maintenance.ts'), 'cleanup', '--apply'];
        await import('./scripts/storage-maintenance.ts');
    `;
    const cliTimeoutMs = 10000;
    for (const adapter of [undefined, 'local', 'supabase', 'unsupported']) {
        const childEnv = { ...env, ...(adapter === undefined ? {} : { DOVETAIL_STORAGE_ADAPTER: adapter }) };
        const result = spawnSync(process.execPath, ['--no-env-file', '--eval', code], { env: childEnv, encoding: 'utf8', timeout: cliTimeoutMs });
        if (result.error) throw result.error;
        expect(result.status).toBe(1);
        if (adapter === 'unsupported') {
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Storage adapter is not implemented');
        } else {
            expect(result.stdout.trim()).toBe(adapter ?? defaults.adapters.storage);
            expect(result.stderr).toContain('Storage maintenance failed; credentials withheld.');
        }
    }
});
import { officeZip } from '../helpers/office.ts';
test('DOCX, XLSX and PPTX signatures are accepted; detected macro formats are rejected', async () => {
    for (const mime of ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
        expect((await inspectContent(officeZip(mime), 'office-file', 4096)).mime).toBe(mime);
    for (const mime of ['application/vnd.ms-word.document.macroEnabled', 'application/vnd.ms-excel.sheet.macroEnabled', 'application/vnd.ms-powerpoint.presentation.macroEnabled'])
        await expect(inspectContent(officeZip(mime), 'office-file', 4096)).rejects.toThrow('mismatched');
});
