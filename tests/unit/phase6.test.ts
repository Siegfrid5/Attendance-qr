// Phase 6 hosting and credential contracts require no external database.
import { test, expect } from 'bun:test';
import { createServer, lazyServer } from '../../server/factory.ts';
import { createVercelHandler, vercelClientIp } from '../../adapters/hosting/vercel/adapter.ts';
import { credentialGeneration, credentialBinding, matchesCredentialBinding } from '../../core/auth/it-credentials.ts';
import { assertLocalDemoEnvironment } from '../../scripts/seed-demo.ts';
import { itCredentials, secret } from '../helpers/phase5.ts';
import { createFeedingTestKeys } from '../helpers/feeding.ts';
import { memoryStorage } from '../helpers/phase4.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import type { ModuleRegistry } from '../../core/modules/registry.ts';
import type { StorageAdapter } from '../../adapters/storage/storage.interface.ts';
import defaults from '../../dovetail.config.ts';
import type { DatabaseAdapter } from '../../core/lib/db.ts';
import type { Application } from '../../server/app.ts';
import { generateModuleManifest } from '../../scripts/module-manifest.ts';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
const registry = createModuleRegistry([{ id: 'landing', name: 'Landing', route: '/', dataTypes: ['string'], maximumBytes: 1024, publicRead: true }]);
const env = { DATABASE_URL: 'postgres://unused.invalid/test', APP_ORIGIN: 'https://app.example', DOVETAIL_STORAGE_ADAPTER: 'supabase', SESSION_SECRET: secret, IT_LOGIN_SECRET: secret, IT_TOTP_SECRET: itCredentials.totpSecret, IT_LOGIN_PATH: itCredentials.loginPath };
// Only startup SELECT and close are used; no application request runs through these unit adapters.
const policyRow = { installationId: '4ca43837-2498-4ca3-8a9c-29bd5f297bb3', mode: 'local', authorityEpoch: '1', managementAudience: 'local', siteRole: 'dovetail_runtime', headRole: null, gatewayProfile: null };
function startupRows(query: string): object[] { return query.includes('overwatch_runtime_duty()') ? [{ duty: 'local' }] : [policyRow]; }
test('the Vercel feeding profile starts with Postgres as its only external service', async (): Promise<void> => {
    const database = {
        execute: async (query: string) => query.includes('overwatch_runtime_duty()') ? [{ duty: 'site' }] : [{ ...policyRow, mode: 'headless', managementAudience: null }],
        close: async () => {},
    } as unknown as DatabaseAdapter;
    const server = await createServer({
        DATABASE_URL: env.DATABASE_URL, APP_ORIGIN: env.APP_ORIGIN, SESSION_SECRET: secret,
        DOVETAIL_SITE_PROFILE: 'feeding', DOVETAIL_OVERWATCH_MODE: 'headless', ...createFeedingTestKeys(),
    }, { host: 'vercel', dependencies: { database: () => database } });
    try {
        expect(server.feeding).toBe(true);
        expect(server.registry.definitions().map(module => module.route)).toEqual(['/feeding']);
        expect(server.storageOrigin).toBeUndefined();
    } finally { await server.close(); }
});
test('credential generations and bindings fail closed while legacy generation one remains compatible', async () => {
    expect(credentialGeneration(undefined)).toBe('1');
    for (const bad of ['0', '01', '-1', '1.2', '9007199254740992'])
        expect(() => credentialGeneration(bad)).toThrow();
    const b = await credentialBinding(itCredentials);
    expect(b).toHaveLength(64);
    expect(matchesCredentialBinding('1', null, '1', b)).toBe(true);
    expect(matchesCredentialBinding('2', null, '2', b)).toBe(false);
    expect(matchesCredentialBinding('2', b, '1', b)).toBe(false);
    expect(await credentialBinding({ ...itCredentials, generation: '2' })).not.toBe(b);
    expect(await credentialBinding({ ...itCredentials, loginSecret: Buffer.alloc(32, 1).toString('base64url') })).not.toBe(b);
});
test('demo CLI rejects remote endpoints and production, requiring loopback explicitly', () => {
    for (const data of [{}, { DATABASE_URL_DIRECT: 'postgres://remote.example/db' }, { DATABASE_URL_DIRECT: 'postgres://localhost/db', NODE_ENV: 'production' }])
        expect(() => assertLocalDemoEnvironment(data)).toThrow();
    for (const host of ['localhost', '127.0.0.1', '[::1]'])
        assertLocalDemoEnvironment({ DATABASE_URL_DIRECT: 'postgres://' + host + '/db' });
});
test('warm initialization reuses one promise and retries after failed resource cleanup', async () => {
    let initialized = 0, closed = 0, fail = true;
    const database = { execute: async (query: string) => startupRows(query), close: async () => { closed++; } } as unknown as DatabaseAdapter;
    const get = lazyServer(() => createServer(env, { host: 'vercel', dependencies: { database: () => { initialized++; return database; }, registry: async () => {
                if (fail)
                    throw Error('injected discovery failure');
                return registry;
            }, storage: () => memoryStorage(1024).storage } }));
    expect(await errorOf(get())).toBeInstanceOf(Error);
    expect(closed).toBe(1);
    fail = false;
    const [a, b] = await Promise.all([get(), get()]);
    expect(a).toBe(b);
    expect(initialized).toBe(2);
    await a.close();
    await b.close();
    expect(closed).toBe(2);
});

test('server startup accepts both hook forms without mutating shared configuration', async function configuredHooks(): Promise<void> {
    const originalHooks = defaults.logging.hooks, originalAdapter = defaults.adapters.storage;
    const originalCookie = { ...defaults.session.cookie }, originalDevelopment = { ...defaults.session.development };
    const database = { execute: async (query: string) => startupRows(query), close: function closeFixture(): Promise<void> { return Promise.resolve(); } } as unknown as DatabaseAdapter;
    function observer(): void { throw new Error('Startup must not dispatch audit hooks'); }
    try {
        for (const hook of [observer, { handler: observer, timeoutMs: defaults.logging.hookTimeoutMs }]) {
            defaults.logging.hooks = [hook];
            for (const host of ['native', 'vercel'] as const) {
                const development = host === 'native';
                const server = await createServer(development ? { ...env, NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:5173', DEV_INSECURE_LOCALHOST: 'true', DOVETAIL_STORAGE_ADAPTER: 'local' } : env, {
                    host, dependencies: {
                        database: function fixtureDatabase(): DatabaseAdapter { return database; },
                        registry: function fixtureRegistry(): Promise<ModuleRegistry> { return Promise.resolve(registry); },
                        storage: function fixtureStorage(): StorageAdapter { return memoryStorage(1024).storage; },
                    },
                });
                try {
                    expect(typeof server.app.fetch).toBe('function');
                    expect(defaults.adapters.storage).toBe(originalAdapter);
                    expect(defaults.session.cookie).toEqual(originalCookie);
                    expect(defaults.session.development).toEqual(originalDevelopment);
                } finally { await server.close(); }
            }
        }
    } catch (error) { throw error; }
    finally { defaults.logging.hooks = originalHooks; }
});

test('hosting validates canonical HTTPS origin and durable storage before creating a pool', async () => {
    let pools = 0;
    for (const change of [{ APP_ORIGIN: '' }, { APP_ORIGIN: 'http://app.example' }, { APP_ORIGIN: 'https://app.example/path' }, { DOVETAIL_STORAGE_ADAPTER: 'local' }, { DOVETAIL_STORAGE_ADAPTER: 'none' }, { DEV_INSECURE_LOCALHOST: 'true' },
        { DOVETAIL_OVERWATCH_MODE: 'headless' }, { DOVETAIL_OVERWATCH_MODE: 'wireless' }, { DOVETAIL_OVERWATCH_MODE: '' },
        { DOVETAIL_RUNTIME_DUTY: 'head' }, { DOVETAIL_INSTALLATION_ID: 'invalid' }])
        expect(await errorOf(createServer({ ...env, ...change }, { host: 'vercel', dependencies: { database: () => { pools++; throw Error('must not initialize'); } } }))).toBeInstanceOf(Error);
    expect(pools).toBe(0);
});

test('startup refuses absent or mismatched policy and closes resources before serving', async function policyStartup(): Promise<void> {
    try {
        for (const rows of [[], [{ ...policyRow, mode: 'wireless' }], [{ ...policyRow, authorityEpoch: '0' }], [policyRow]]) {
            let closed = 0, discovered = false;
            const database = { execute: async () => rows, close: async () => { closed++; } } as unknown as DatabaseAdapter;
            const failure = await errorOf(createServer({ ...env, DOVETAIL_INSTALLATION_ID: '0e6861a1-9e81-48e9-ad7f-fbfa5fffc334' }, {
                dependencies: { database: () => database, registry: async () => { discovered = true; return registry; } },
            }));
            expect(failure).toBeInstanceOf(Error);
            expect(closed).toBe(1);
            expect(discovered).toBe(false);
        }
    } catch (error) { throw error; }
});
test('Vercel trusts only one valid platform-overwritten client IP', () => {
    const request = (headers: Record<string, string>) => new Request(env.APP_ORIGIN, { headers });
    expect(vercelClientIp(request({ 'x-forwarded-for': '1.2.3.4' }))).toBeNull();
    expect(vercelClientIp(request({ 'x-vercel-forwarded-for': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' }))).toBe('1.2.3.4');
    for (const value of ['1.2.3.4, 9.9.9.9', 'garbage', '1.2.3.4:80'])
        expect(vercelClientIp(request({ 'x-vercel-forwarded-for': value }))).toBeNull();
});
test('Vercel shell routing, hidden POST forwarding, JSON 404 and security headers are preserved', async () => {
    let inits = 0;
    const calls: Array<{
        path: string;
        ip: unknown;
    }> = [];
    const app = { fetch: async (request: Request, context: {
            clientIp?: string | null;
        }) => { calls.push({ path: new URL(request.url).pathname, ip: context.clientIp }); return Response.json({ error: 'not found' }, { status: 404 }); } } as unknown as Application;
    const handler = createVercelHandler({ initialize: async () => { inits++; return { app, registry, itPath: itCredentials.loginPath, storageOrigin: undefined }; }, shell: async () => '<html>shell</html>', trustedPlatform: () => true });
    const res = await handler.fetch(new Request(env.APP_ORIGIN + '/'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("object-src 'none'");
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(await (await handler.fetch(new Request(env.APP_ORIGIN + itCredentials.loginPath, { method: 'HEAD' }))).text()).toBe('');
    expect((await handler.fetch(new Request(env.APP_ORIGIN + itCredentials.loginPath + '/session', { method: 'POST', headers: { 'x-vercel-forwarded-for': '1.2.3.4' } }))).status).toBe(404);
    expect(calls[0]).toEqual({ path: itCredentials.loginPath + '/session', ip: '1.2.3.4' });
    const unknown = await handler.fetch(new Request(env.APP_ORIGIN + '/api/no-such-route'));
    expect(unknown.headers.get('content-type')).toContain('application/json');
    expect(inits).toBe(1);
});
test('untrusted hosts cannot activate the Vercel header trust rule', async () => { let called = false; const handler = createVercelHandler({ initialize: async () => { called = true; throw Error('not reached'); }, shell: async () => '', trustedPlatform: () => false }); expect((await handler.fetch(new Request(env.APP_ORIGIN))).status).toBe(503); expect(called).toBe(false); });
test('module manifest is reproducible, explicit, and excludes the root template', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-manifest-'));
    try {
        await mkdir(join(root, 'modules'));
        await mkdir(join(root, 'modules', '_template'));
        await writeFile(join(root, 'modules', '_template', 'module.config.ts'), 'throw Error("must never load template");');
        await mkdir(join(root, 'modules', 'news'));
        await writeFile(join(root, 'modules', 'news', 'module.config.ts'), "export default {id:'news',name:'News',route:'/news',dataTypes:['string'],maximumBytes:1024};");
        const output = join(root, 'manifest.ts');
        expect(await generateModuleManifest(join(root, 'modules'), output)).toEqual({ modules: 1 });
        const before = await readFile(output, 'utf8');
        expect(before).toContain('import definition0');
        expect(before).not.toContain('_template');
        await generateModuleManifest(join(root, 'modules'), output);
        expect(await readFile(output, 'utf8')).toBe(before);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
// The CLI and inert-import checks clear all private infrastructure inputs before spawning.
test('owner CLI entry points refuse missing direct credentials without writes or private output', () => {
    const clean = { ...process.env };
    for (const key of Object.keys(clean))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|SUPABASE|^IT_|^CI$/i.test(key))
            delete clean[key];
    for (const file of ['reset-it', 'rotate-it-secret', 'transfer-it', 'seed-demo']) {
        const result = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/' + file + '.ts'], { env: clean });
        expect(result.exitCode).toBe(1);
        expect(new TextDecoder().decode(result.stdout)).toBe('');
        expect(new TextDecoder().decode(result.stderr)).not.toContain('postgres://');
    }
    const code = ['scripts/reset-it', 'scripts/rotate-it-secret', 'scripts/transfer-it', 'scripts/seed-demo', 'scripts/build-vercel', 'scripts/module-manifest', 'scripts/check-hosting', 'server/factory'].map(p => "await import('./" + p + ".ts')").join(';');
    const result = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', code], { env: clean });
    expect(result.exitCode).toBe(0);
    expect(new TextDecoder().decode(result.stdout)).toBe('');
    expect(new TextDecoder().decode(result.stderr)).toBe('');
});
