import { test, expect } from 'bun:test';
import type { Database } from '../../core/lib/db.ts';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { withRuntimeDatabase } from '../helpers/runtime.ts';
import { phase5Fixture, httpClient, IT, MEMBER, password, itCredentials, totp } from '../helpers/phase5.ts';
import { domainDefinition, domainRoutes, recordService } from '../helpers/domain-module.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { createApp } from '../../server/app.ts';
import { createRuntime } from '../../server/runtime.ts';
import type { AppOptions } from '../../server/runtime.ts';
async function isolated(operation: (db: Database, options: AppOptions) => Promise<void>): Promise<void> {
    const owner = await createEmbeddedAdapter({ schema: 'dovetail_domain_module' });
    try {
        const fixture = await phase5Fixture(owner);
        fixture.config.permissions.grants.member = { records: ['view', 'create'] };
        fixture.config.permissions.grants.admin = { records: ['view', 'create'] };
        const registry = createModuleRegistry([...fixture.registry.definitions(), domainDefinition]);
        await registry.synchronize(owner);
        await owner.execute('CREATE TABLE module_records(uid text PRIMARY KEY, creator_uid text NOT NULL REFERENCES accounts(uid), label text NOT NULL)');
        await owner.execute('ALTER TABLE module_records ENABLE ROW LEVEL SECURITY');
        await owner.execute("CREATE POLICY module_runtime ON module_records USING (current_user='dovetail_runtime') WITH CHECK (current_user='dovetail_runtime')");
        await withRuntimeDatabase(owner, async function run(db): Promise<void> {
            try {
                await owner.execute('GRANT SELECT,INSERT ON module_records TO dovetail_runtime');
                await operation(db, { ...fixture, database: db, registry, moduleRoutes: [domainRoutes] });
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
    finally { await owner.close(); }
}
test('domain module owns relational data, enforces scopes and preserves IT inspection', async function domainAccess(): Promise<void> {
    try {
        await isolated(async function check(db, options): Promise<void> {
            try {
                const app = createApp(options), member = httpClient(app), other = httpClient(app), it = httpClient(app);
                expect((await httpClient(app).request('/api/modules/records/records')).status).toBe(401);
                expect((await member.login()).response.status).toBe(200);
                expect((await other.login('other')).response.status).toBe(200);
                expect((await member.request('/api/modules/records/records', 'POST', { label: 'One record' })).status).toBe(201);
                expect((await member.request('/api/modules/records/records', 'POST', { label: 'CSRF bypass' }, { 'x-csrf-token': 'bad' })).status).toBe(403);
                expect((await member.request('/api/modules/records/records')).status).toBe(200);
                expect((await (await other.request('/api/modules/records/records')).json()).data).toEqual([]);
                expect((await it.login('IT', password, itCredentials.loginPath + '/session', { secret: options.sessionSecret, totp: await totp(db) })).response.status).toBe(200);
                expect((await (await it.request('/api/modules/records/records')).json()).data).toHaveLength(1);
                expect((await (await it.request('/api/overwatch/logs')).json()).data.some((row: { event_kind: string }) => row.event_kind === 'module_mutation')).toBe(true);
                expect(await db.execute("SELECT action FROM logs WHERE actor_uid=$1 AND module='records' AND event_kind='it_action' AND action='module_request:get'", [IT])).toHaveLength(1);
                expect(await db.execute('SELECT uid FROM posts')).toEqual([]);
                expect((await member.request('/api/modules/records/posts')).status).toBe(403);
                const narrowed = createModuleRegistry([...options.registry.definitions().filter(module => module.id !== domainDefinition.id), { ...domainDefinition, permissions: { member: ['view'] } }]);
                const narrowedClient = httpClient(createApp({ ...options, registry: narrowed }));
                expect((await narrowedClient.login()).response.status).toBe(200);
                expect((await narrowedClient.request('/api/modules/records/records', 'POST', { label: 'restricted' })).status).toBe(403);
                expect(await db.execute("SELECT action FROM logs WHERE actor_uid=$1 AND module='records' AND event_kind='permission_denial' AND outcome='denied'", [MEMBER])).toHaveLength(1);
                options.config.roles.subsets.reader = { grants: { records: ['view'] } };
                await db.execute("UPDATE accounts SET subset='reader' WHERE role='admin'");
                const admin = httpClient(createApp(options));
                expect((await admin.login('admin')).response.status).toBe(200);
                expect((await (await admin.request('/api/modules/records/records')).json()).data).toHaveLength(1);
                expect((await admin.request('/api/modules/records/records', 'POST', { label: 'outside subset' })).status).toBe(403);
                await db.execute("UPDATE accounts SET status='suspended' WHERE uid=$1", [MEMBER]);
                expect((await member.request('/api/modules/records/records')).status).toBe(401);
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
}, 30000);
test('domain services recheck authority and roll back when mandatory audit insertion fails', async function domainRollback(): Promise<void> {
    try {
        await isolated(async function check(db, options): Promise<void> {
            try {
                const runtime = createRuntime(options), logger = runtime.forRequest(null).logger;
                const service = recordService(runtime, logger);
                const [account] = await db.execute<{ password_hash: string }>('SELECT password_hash FROM accounts WHERE uid=$1', [MEMBER]);
                if (!account) throw new Error('Member fixture missing');
                const issued = await runtime.forRequest(null).sessions.issueAuthenticated({ accountUid: MEMBER, verifiedPasswordHash: account.password_hash });
                const context = { actorUid: MEMBER, sessionId: issued.session.id };
                await expect(service.create({ actorUid: MEMBER }, { label: 'created', role: 'IT' })).rejects.toThrow('label');
                const failing: Database = { ...db, transaction: operation => db.transaction(tx => operation({ ...tx, execute: async function failAudit(query, parameters) {
                    try {
                        if (query.startsWith('INSERT INTO logs')) throw new Error('Injected audit failure');
                        return await tx.execute(query, parameters);
                    } catch (error) { throw error; }
                } })) };
                const failingRuntime = createRuntime({ ...options, database: failing });
                await expect(recordService(failingRuntime, failingRuntime.forRequest(null).logger).create(context, { label: 'rolled back' })).rejects.toThrow('audit failure');
                expect(await db.execute('SELECT uid FROM module_records')).toEqual([]);
                await db.execute("UPDATE accounts SET status='suspended' WHERE uid=$1", [MEMBER]);
                await expect(service.create(context, { label: 'revoked' })).rejects.toThrow();
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
}, 30000);
test('diagnostics are traceable and exclude secrets; reporting failure preserves the response', async function diagnostics(): Promise<void> {
    try {
        await isolated(async function check(db, options): Promise<void> {
            try {
                const client = httpClient(createApp(options));
                await client.login();
                const response = await client.request('/api/modules/records/failure?secret=DO-NOT-STORE');
                expect(response.status).toBe(500);
                const payload: { error: { requestId: string; message: string } } = await response.json();
                expect(payload.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
                const rows = await db.execute('SELECT action,module,target_uid,outcome,event_kind FROM logs WHERE target_uid=$1', [payload.error.requestId]);
                expect(rows).toEqual([{ action: 'request_failed:get:internal_error', module: 'records', target_uid: payload.error.requestId, outcome: 'error', event_kind: 'application_error' }]);
                expect(JSON.stringify(rows) + JSON.stringify(payload)).not.toContain('DO-NOT-STORE');
                const warnings: unknown[][] = [], previous = console.error;
                const failing: Database = { ...db, transaction: operation => db.transaction(tx => operation({ ...tx, execute: async function failReport(query, parameters) {
                    try {
                        if (query.startsWith('INSERT INTO logs')) throw new Error('DO-NOT-STORE database credentials');
                        return await tx.execute(query, parameters);
                    } catch (error) { throw error; }
                } })) };
                try {
                    console.error = function capture(...args: unknown[]): void { warnings.push(args); };
                    const fallback = await createApp({ ...options, database: failing }).fetch(new Request('http://localhost/api/modules/records/failure', { headers: { cookie: [...client.cookies].map(([key, value]) => key + '=' + value).join('; ') } }));
                    expect(fallback.status).toBe(500);
                    expect((await fallback.json()).error.requestId).toBeString();
                    expect(warnings).toHaveLength(1);
                    expect(JSON.stringify(warnings)).not.toContain('DO-NOT-STORE');
                } finally { console.error = previous; }
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
}, 30000);
