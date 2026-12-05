// The same authentication/HTTP assertions run on embedded and restricted real Postgres.
import { expect } from 'bun:test';
import { runItGateIsolationContract, runAccountSessionBoundaryContract } from './overwatch-security.contract.ts';
import { runOverwatchPolicyContract } from './overwatch-policy.contract.ts';
import { runItFilesContract } from './overwatch-files.contract.ts';
import { runOverwatchApiContract } from './overwatch-api.contract.ts';
import { runHeadlessContract, runWirelessContract, runDirectHeadContract } from './overwatch-modes.contract.ts';
import { createRuntime } from '../../server/runtime.ts';
import { cleanupRateWindows } from '../../scripts/maintenance.ts';
import type { Database } from '../../core/lib/db.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { phase5Fixture, phase5Config, httpClient, application, password, itCredentials, IT, MEMBER, secret, totp } from '../../tests/helpers/phase5.ts';
import { hashPassword, needsRehash } from '../../core/auth/password.ts';
import { createRateLimiter } from '../../core/rate-limits/limiter.ts';
import { bootstrapIt } from '../../scripts/bootstrap.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { checkModuleSession } from '../../core/modules/authority.ts';

export async function runModuleIdleContract(owner: Database): Promise<void> {
    const fixture = await phase5Fixture(owner);
    const registry = createModuleRegistry(fixture.registry.definitions().map(module => module.id === 'news'
        ? { ...module, session: { authenticated: true, idleSeconds: 120 } } : module));
    await withRuntimeDatabase(owner, async (db): Promise<void> => {
        const client = httpClient(application(db, { ...fixture, registry }));
        expect((await client.login()).response.status).toBe(200);
        const input = { dataType: 'string', data: 'idle regression', visibility: 'owner' };
        expect((await client.request('/api/modules/news/posts', 'POST', input)).status).toBe(201);
        await owner.execute("UPDATE sessions SET created_at=clock_timestamp()-interval '600 seconds',last_seen_at=clock_timestamp()-interval '600 seconds' WHERE account_uid=$1", [MEMBER]);
        const [session] = await db.execute<{ id: string }>('SELECT id FROM sessions WHERE account_uid=$1 AND revoked_at IS NULL', [MEMBER]);
        const denied = await checkModuleSession(db, { actorUid: MEMBER, sessionId: session.id }, { uid: MEMBER, role: 'member', status: 'active' }, registry.get('news')).then(() => null, (error: unknown) => error);
        expect(denied).toBeInstanceOf(Error);
        expect((await client.request('/api/modules/news/posts', 'POST', input)).status).toBe(403);
        // A repeated request or another page's successful session renewal must not revive this module.
        expect((await client.request('/api/auth/session')).status).toBe(200);
        expect((await client.request('/api/modules/news/posts', 'POST', input)).status).toBe(403);
        expect((await (await client.request('/api/modules/news/posts')).json()).data.posts).toEqual([]);
        expect(await db.execute('SELECT uid FROM posts')).toHaveLength(1);
        expect((await client.login()).response.status).toBe(200);
        expect((await client.request('/api/modules/news/posts', 'POST', input)).status).toBe(201);
    });
}

export async function runItReadAuditContract(owner: Database): Promise<void> {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async (db): Promise<void> => {
        const sessions = createRuntime({ ...fixture, database: db }).forRequest(null).sessions;
        const [seat] = await db.execute<{ hash: string }>('SELECT password_hash AS hash FROM accounts WHERE uid=$1', [IT]);
        for (const [path, action] of [['modules', 'modules_viewed'], ['storage', 'storage_viewed'], ['logs', 'logs_viewed']] as const) {
            const issued = await sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch' });
            const client = httpClient(application(db, fixture));
            client.cookies.set('dovetail_session', issued.token);
            expect((await client.request('/api/overwatch/' + path)).status).toBe(200);
            const audits = await db.execute("SELECT event_class,event_kind FROM logs WHERE action=$1 AND session_id=$2", [action, issued.session.id]);
            expect(audits).toEqual([{ event_class: 'mandatory', event_kind: 'it_action' }]);
            const failing: Database = { ...db, transaction: operation => db.transaction(tx => operation({ ...tx,
                execute: async <Row extends object>(query: string, args?: unknown[]): Promise<Row[]> => {
                    if (query.startsWith('INSERT INTO logs') && args?.[1] === action) throw new Error('Injected read audit failure');
                    return tx.execute<Row>(query, args);
                },
            })) };
            const failed = httpClient(application(failing, fixture));
            failed.cookies.set('dovetail_session', issued.token);
            expect((await failed.request('/api/overwatch/' + path)).status).toBe(500);
            let revoke = true;
            const revoked: Database = { ...db, execute: async <Row extends object>(query: string, args?: unknown[]): Promise<Row[]> => {
                const rows = await db.execute<Row>(query, args);
                if (revoke && query.startsWith('WITH instant AS MATERIALIZED')) {
                    revoke = false;
                    await owner.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE id=$1', [issued.session.id]);
                }
                return rows;
            } };
            const stale = httpClient(application(revoked, fixture));
            stale.cookies.set('dovetail_session', issued.token);
            expect((await stale.request('/api/overwatch/' + path)).status).toBe(403);
            expect(await db.execute('SELECT id FROM logs WHERE action=$1 AND session_id=$2', [action, issued.session.id])).toHaveLength(1);
        }
    });
}
export async function runBootstrapContract(owner: Database) {
    await applyMigrations(owner);
    const config = phase5Config(), input = { username: 'owner', password, ...itCredentials };
    expect(await bootstrapIt(owner, config, input)).toEqual({ apply: false, willCreate: 'IT' });
    expect(await owner.execute('SELECT * FROM accounts')).toEqual([]);
    const result = await bootstrapIt(owner, config, { ...input, apply: true });
    expect(result).toHaveProperty('uid');
    expect((await owner.execute("SELECT value::text AS value FROM uid_counter WHERE name='account'"))[0].value).toBe('1');
    expect((await owner.execute('SELECT event_class FROM logs'))[0].event_class).toBe('mandatory');
    const refused = await bootstrapIt(owner, config, { ...input, apply: true }).then(() => null, error => error);
    expect(refused).toBeInstanceOf(Error);
    expect(refused.message).toContain('empty');
}
export async function runLoginContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const app = application(db, fixture), client = httpClient(app);
        const result = await client.login(' MEMBER ');
        expect(result.response.status).toBe(200);
        expect(result.payload.data.actor.uid).toBe(MEMBER);
        expect(result.payload.data.token).toBeUndefined();
        expect(JSON.stringify(result.payload)).not.toContain('$argon2');
        const raw = client.cookies.get('dovetail_session')!;
        expect(raw).toHaveLength(43);
        const rows = await db.execute<{
            id: string;
        }>('SELECT id FROM sessions WHERE account_uid=$1', [MEMBER]);
        expect(rows[0].id).toHaveLength(64);
        expect(JSON.stringify(await db.execute('SELECT * FROM logs'))).not.toContain(raw);
        expect((await client.login()).response.status).toBe(200);
        expect(client.cookies.get('dovetail_session')).not.toBe(raw);
        expect((await db.execute('SELECT revoked_at FROM sessions WHERE id=$1', [rows[0].id]))[0].revoked_at).not.toBeNull();
        const valid = await client.request('/api/auth/session');
        expect(valid.status).toBe(200);
        expect(valid.headers.getSetCookie().some(c => c.startsWith('dovetail_session='))).toBe(true);
        const before = (await db.execute('SELECT failed_attempts,last_login_at FROM accounts WHERE uid=$1', [IT]))[0];
        expect((await httpClient(app, 'http://localhost', '127.0.0.2').login('IT')).response.status).toBe(401);
        expect((await db.execute('SELECT failed_attempts,last_login_at FROM accounts WHERE uid=$1', [IT]))[0]).toEqual(before);
        expect((await client.request('/api/auth/logout', 'POST', {})).status).toBe(200);
        expect((await client.request('/api/auth/session')).status).toBe(200);
        expect(client.cookies.has('dovetail_session')).toBe(false);
    });
}
export async function runRehashContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    const old = await hashPassword(password, { ...fixture.config.roles.password, memoryCost: 19456 });
    await owner.execute('UPDATE accounts SET password_hash=$2 WHERE uid=$1', [MEMBER, old]);
    fixture.config.roles.password.minimumLength = 64;
    await withRuntimeDatabase(owner, async (db) => {
        const sessions = createRuntime({ database: db, ...fixture }).forRequest('127.0.0.1').sessions, prior = await sessions.issueAuthenticated({ accountUid: MEMBER, verifiedPasswordHash: old });
        const client = httpClient(application(db, fixture));
        expect((await client.login()).response.status).toBe(200);
        const [account] = await owner.execute<{
            password_hash: string;
            last_login_at: unknown;
        }>('SELECT password_hash,last_login_at FROM accounts WHERE uid=$1', [MEMBER]);
        expect(needsRehash(account.password_hash, fixture.config.roles.password)).toBe(false);
        expect(account.last_login_at).not.toBeNull();
        expect((await sessions.validate(prior.token)).actor.uid).toBe(MEMBER);
        expect(await db.execute("SELECT id FROM logs WHERE action='password_rehashed' AND event_class='mandatory'")).toHaveLength(1);
    });
}
export async function runLockoutContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    fixture.config.limits.overrides.requests = { perKey: null, login: { account: 20, ip: 20 } };
    await withRuntimeDatabase(owner, async (db) => {
        const client = httpClient(application(db, fixture));
        for (let i = 0; i < 6; i++)
            expect((await client.login('member', 'wrong password')).response.status).toBe(401);
        expect((await db.execute('SELECT failed_attempts,locked_until FROM accounts WHERE uid=$1', [MEMBER]))[0].failed_attempts).toBe(5);
        expect(await db.execute("SELECT id FROM logs WHERE action='lockout_started' AND event_class='mandatory'")).toHaveLength(1);
        expect(await db.execute("SELECT id FROM logs WHERE action='login_failed' AND event_class='limitable'")).toHaveLength(6);
    });
}
export async function runTotpContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const app = application(db, fixture), client = httpClient(app);
        const input = { secret: secret, totp: await totp(owner) };
        const first = await client.login('IT', password, itCredentials.loginPath + '/session', input);
        expect(first.response.status).toBe(200);
        expect(first.payload.data.actor.role).toBe('IT');
        expect((await httpClient(app).login('IT', password, itCredentials.loginPath + '/session', input)).response.status).toBe(401);
        expect(await db.execute("SELECT id FROM logs WHERE event_class='mandatory' AND event_kind='it_action'")).not.toHaveLength(0);
    });
}
export async function runRateContract(owner: Database) {
    await applyMigrations(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const limiter = createRateLimiter({ database: db, secret, random: () => 1 }), rule = { windowSeconds: 60, maximum: 3 };
        for (let i = 0; i < 3; i++)
            expect((await limiter.check('test', 'private-identifying-key', rule)).allowed).toBe(true);
        const denial = await limiter.check('test', 'private-identifying-key', rule);
        expect(denial.allowed).toBe(false);
        expect(denial.retryAfter).toBeGreaterThan(0);
        const rows = await db.execute('SELECT * FROM rate_windows');
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain('private-identifying-key');
        expect(rows[0].hits).toBe(3);
        await owner.execute("UPDATE rate_windows SET expires_at=now()-interval '1 second'");
        expect(await db.transaction(tx => limiter.prune(tx))).toBe(1);
        expect(await db.execute('SELECT * FROM logs')).toEqual([]);
    });
}
export async function runHttpContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const app = application(db, fixture), client = httpClient(app);
        const before = (await db.execute("SELECT value::text FROM uid_counter WHERE name='guest'"))[0].value;
        const wrong = new Request('http://localhost/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member', password }) });
        expect((await app.fetch(wrong, { clientIp: '127.0.0.1' })).status).toBe(403);
        expect((await db.execute("SELECT value::text FROM uid_counter WHERE name='guest'"))[0].value).toBe(before);
        expect((await client.login()).response.status).toBe(200);
        const created = await client.request('/api/modules/news/posts', 'POST', { dataType: 'string', data: '<script>alert(1)</script>', visibility: 'module' });
        expect(created.status).toBe(201);
        const { data: post } = await created.json();
        expect((await client.request('/api/posts/' + post.uid, 'PATCH', { expectedRevision: '99', input: { dataType: 'string', data: 'stale', visibility: 'module' } })).status).toBe(409);
        const spoof = await client.request('/api/modules/news/posts', 'POST', { dataType: 'string', data: 'x', visibility: 'module', actorUid: IT });
        expect(spoof.status).toBe(400);
        expect((await client.request('/api/overwatch/logs')).status).toBe(403);
        client.cookies.set('dovetail_session', 'A'.repeat(43));
        const invalid = await client.request('/api/modules');
        expect(invalid.status).toBe(401);
        expect(await db.execute("SELECT * FROM logs WHERE event_kind='session_failure'")).toEqual([]);
    });
}
export async function runGuestAdmissionContract(owner: Database): Promise<void> {
    try {
        const fixture = await phase5Fixture(owner);
        fixture.config.limits.overrides.requests = { perKey: null, guestCreation: { perKey: 1 } };
        const [{ at }] = await owner.execute<{ at: Date | string }>('SELECT clock_timestamp() AS at');
        const rateInstant = new Date(at).toISOString();
        await withRuntimeDatabase(owner, async function throttledGuest(db): Promise<void> {
            try {
                // Keep both admissions in one window even when wall time crosses a minute boundary.
                const fixedClock: Database = { ...db, transaction: function transaction<T>(operation: (tx: import('../../core/lib/db.ts').DatabaseTransaction) => Promise<T>): Promise<T> {
                    return db.transaction(async function fixedRateClock(tx): Promise<T> {
                        try {
                            return await operation({ ...tx, execute: function execute<Row extends object>(query: string, args: unknown[] = []): Promise<Row[]> {
                                if (query.startsWith('WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())/'))
                                    return tx.execute<Row>(query.replaceAll('clock_timestamp()', '$4::timestamptz'), [...args, rateInstant]);
                                return tx.execute<Row>(query, args);
                            } });
                        } catch (error) { throw error; }
                    });
                } };
                const app = application(fixedClock, fixture), a = httpClient(app), b = httpClient(app);
                expect((await a.request('/api/modules')).status).toBe(200);
                expect((await b.request('/api/modules')).status).toBe(200);
                expect(b.cookies.has('dovetail_session')).toBe(false);
                expect(await db.execute('SELECT * FROM sessions')).toHaveLength(1);
                expect((await db.execute("SELECT value::text FROM uid_counter WHERE name='guest'"))[0].value).toBe('1');
                expect((await b.login()).response.status).toBe(200);
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
}
export async function runLoginRollbackContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    const old = await hashPassword(password, { ...fixture.config.roles.password, memoryCost: 19456 });
    await owner.execute('UPDATE accounts SET password_hash=$2 WHERE uid=$1', [MEMBER, old]);
    await owner.execute("CREATE FUNCTION reject_auth_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$");
    await owner.execute('CREATE TRIGGER reject_auth_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION reject_auth_audit()');
    try {
        await withRuntimeDatabase(owner, async (db) => { const client = httpClient(application(db, fixture)); expect((await client.login()).response.status).toBe(500); expect(await db.execute('SELECT * FROM sessions')).toEqual([]); expect((await db.execute('SELECT last_login_at FROM accounts WHERE uid=$1', [MEMBER]))[0].last_login_at).toBeNull(); expect((await owner.execute('SELECT password_hash FROM accounts WHERE uid=$1', [MEMBER]))[0].password_hash).toBe(old); });
    }
    finally {
        await owner.execute('DROP TRIGGER reject_auth_audit ON logs');
        await owner.execute('DROP FUNCTION reject_auth_audit()');
    }
}
export async function runTransportContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async (db) => {
        const app = application(db, fixture), client = httpClient(app);
        expect((await client.login()).response.status).toBe(200);
        const raw = client.cookies.get('dovetail_session')!;
        const unsafe = await app.fetch(new Request('http://localhost/api/auth/logout', { method: 'POST', headers: { origin: 'http://localhost', cookie: 'dovetail_session=' + raw } }), { clientIp: '127.0.0.1' });
        expect(unsafe.status).toBe(403);
        const wrongOrigin = await app.fetch(new Request('http://localhost/api/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example', cookie: 'dovetail_session=' + raw } }), { clientIp: '127.0.0.1' });
        expect(wrongOrigin.status).toBe(403);
        fixture.config.session.transport = 'header';
        const headerApp = application(db, fixture);
        const logged = await headerApp.fetch(new Request('http://localhost/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member', password }) }), { clientIp: '127.0.0.2' });
        expect(logged.status).toBe(200);
        const { data } = await logged.json();
        expect(data.token).toHaveLength(43);
        expect((await headerApp.fetch(new Request('http://localhost/api/auth/session', { headers: { authorization: 'Bearer ' + data.token } }), { clientIp: '127.0.0.2' })).status).toBe(200);
        expect((await headerApp.fetch(new Request('http://localhost/api/auth/session', { headers: { authorization: 'Bearer ' + data.token, cookie: 'dovetail_session=' + raw } }), { clientIp: '127.0.0.2' })).status).toBe(401);
    });
}
export async function runAuditAdmissionContract(owner: Database) {
    const fixture = await phase5Fixture(owner);
    fixture.config.limits.overrides.logging = { permission_denial: { perWindow: 1 } };
    await withRuntimeDatabase(owner, async (db) => {
        const runtime = createRuntime({ database: db, ...fixture }), logger = runtime.forRequest('127.0.0.1').logger;
        for (let i = 0; i < 3; i++) {
            await logger.record({ kind: 'permission_denial', actorRole: 'member', actorUid: MEMBER, action: 'denied', outcome: 'denied' });
            await logger.record({ kind: 'account_mutation', actorUid: MEMBER, action: 'changed', outcome: 'success' });
        }
        expect(await db.execute("SELECT id FROM logs WHERE event_kind='permission_denial'")).toHaveLength(1);
        expect(await db.execute("SELECT id FROM logs WHERE event_class='mandatory'")).toHaveLength(3);
        fixture.config.limits.overrides.requests = { perKey: 1 };
        const app = application(db, fixture);
        expect((await app.fetch(new Request('http://localhost/api/auth/csrf', { headers: { 'x-forwarded-for': '1.1.1.1' } }), { clientIp: '127.0.0.9' })).status).toBe(200);
        const denied = await app.fetch(new Request('http://localhost/api/auth/csrf', { headers: { 'x-forwarded-for': '2.2.2.2' } }), { clientIp: '127.0.0.9' });
        expect(denied.status).toBe(429);
        expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(0);
        expect((await app.fetch(new Request('http://localhost/api/auth/csrf'))).status).toBe(200);
        expect((await app.fetch(new Request('http://localhost/api/auth/csrf'))).status).toBe(429);
        await owner.execute("UPDATE rate_windows SET expires_at=clock_timestamp()-interval '1 second'");
        expect((await cleanupRateWindows(owner)).deleted).toBe(0);
        expect((await cleanupRateWindows(owner, { apply: true, batchSize: 1, actorUid: IT })).deleted).toBe(1);
        expect(await db.execute("SELECT id FROM logs WHERE action='cleanup_rate_windows:1' AND event_class='mandatory'")).toHaveLength(1);
    });
}
export const authenticationContracts = [['module idle remains expired after renewal', runModuleIdleContract], ['fresh and audited IT reads', runItReadAuditContract], ['direct wireless head', runDirectHeadContract], ['published API response schemas', runOverwatchApiContract], ['IT file and cleanup capability cutover', runItFilesContract], ['headless enforcement and rollback', runHeadlessContract], ['wireless SQL and gateway isolation', runWirelessContract], ['Overwatch installation policy', runOverwatchPolicyContract], ['IT gate isolation', runItGateIsolationContract], ['account session boundary', runAccountSessionBoundaryContract], ['cookie/header isolation', runTransportContract], ['audit caps and trusted IP admission', runAuditAdmissionContract], ['preview-first bootstrap', runBootstrapContract], ['login, digest storage and cookie renewal', runLoginContract], ['verified password rehash', runRehashContract], ['atomic lockout transitions', runLockoutContract], ['IT factors and TOTP replay', runTotpContract], ['opaque coarse-window admission', runRateContract], ['HTTP policy, CSRF and revision errors', runHttpContract], ['guest throttle preserves login', runGuestAdmissionContract], ['login audit failure rolls back', runLoginRollbackContract]] as const;
