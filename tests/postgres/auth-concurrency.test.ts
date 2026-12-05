// Independent connections and named barriers verify authentication and admission races.
import { test, expect } from 'bun:test';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import { withRuntimeDatabase, postgresTestTimeout } from '../helpers/runtime.ts';
import { phase5Fixture, httpClient, application, password, itCredentials, IT, MEMBER, secret, totp } from '../helpers/phase5.ts';
import { createRateLimiter } from '../../core/rate-limits/limiter.ts';
import { createAuthenticationService, createPasswordWork } from '../../core/auth/login.ts';
import { createRuntime } from '../../server/runtime.ts';
import { AuthenticationError } from '../../core/errors/index.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw Error('CI REQUIRES TEST_DATABASE_URL');
const integration = url ? test : test.skip;
const gate = () => { let release!: () => void; const promise = new Promise<void>(done => { release = done; }); return { promise, release }; };
async function fixture(operation: (db: import('../../core/lib/db.ts').Database, others: import('../../core/lib/db.ts').Database[], owner: import('../../core/lib/db.ts').Database, setup: Awaited<ReturnType<typeof phase5Fixture>>, wait: <T>(p: Promise<T>, name: string) => Promise<T>) => Promise<void>) {
    const deadline = performance.now() + postgresTestTimeout * .95;
    const wait = async <T>(promise: Promise<T>, name: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Authentication barrier timed out: ' + name)), Math.max(0, deadline - performance.now())); })]);
        }
        finally {
            clearTimeout(timer);
        }
    };
    await withPostgresSchema(url!, 'dovetail_auth_race_', async (owner, schema) => {
        const setup = await phase5Fixture(owner);
        setup.config.limits.overrides.requests = { perKey: null, login: { ip: 50, account: 50 } };
        const connections = Array.from({ length: 5 }, () => createFixtureConnection(owner, url!, schema));
        try {
            await withRuntimeDatabase(owner, (db, wrap) => operation(db, connections.map(wrap), owner, setup, wait));
        }
        finally {
            await Promise.all(connections.map(c => c.close()));
        }
    });
}
integration('real Phase 5 race: concurrent failures have one lockout transition', () => fixture(async (db, others, _owner, setup) => { const responses = await Promise.all(others.map((other, i) => httpClient(application(other, setup), 'http://localhost', '127.0.0.' + (i + 1)).login('member', 'wrong password'))); expect(responses.every(r => r.response.status === 401)).toBe(true); expect((await db.execute('SELECT failed_attempts FROM accounts WHERE uid=$1', [MEMBER]))[0].failed_attempts).toBe(5); expect(await db.execute("SELECT id FROM logs WHERE action='lockout_started'")).toHaveLength(1); expect(await db.execute('SELECT * FROM sessions')).toEqual([]); }), postgresTestTimeout);
integration('real Phase 5 race: one concurrent IT TOTP use succeeds', () => fixture(async (db, others, owner, setup) => { const token = await totp(owner), responses = await Promise.all(others.slice(0, 2).map((other, i) => httpClient(application(other, setup), 'http://localhost', '127.0.0.' + (i + 1)).login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: token }))); expect(responses.map(r => r.response.status).sort()).toEqual([200, 401]); expect(await db.execute('SELECT id FROM sessions WHERE account_uid=$1', [IT])).toHaveLength(1); }), postgresTestTimeout);
integration('real Phase 5 race: durable admission contention, rollback and reconnect', () => fixture(async (db, others, owner, _setup, wait) => {
    const limiters = others.map(database => createRateLimiter({ database, secret, random: () => 1 })), rule = { windowSeconds: 900, maximum: 5 };
    const decisions = await wait(Promise.all(Array.from({ length: 12 }, (_, i) => limiters[i % 5].check('concurrent', 'key', rule))), 'concurrent admission settlement');
    expect(decisions.filter(d => d.allowed)).toHaveLength(5);
    expect((await wait(db.execute('SELECT hits FROM rate_windows'), 'read admission hits'))[0].hits).toBe(5);
    const rollback = await wait(db.transaction(async (tx) => { await limiters[0].consume(tx, 'rollback', 'key', rule); throw Error('rollback'); }).then(() => null, error => error), 'rollback settlement');
    expect(rollback).toBeInstanceOf(Error);
    expect(await db.execute('SELECT hits FROM rate_windows')).toHaveLength(1);
    const reopened = createFixtureConnection(owner, url!);
    try {
        await wait(reopened.transaction(async (tx) => { await tx.execute('SET LOCAL ROLE dovetail_runtime'); expect((await tx.execute('SELECT hits FROM rate_windows'))[0].hits).toBe(5); }), 'reconnect read');
    }
    finally {
        await reopened.close();
    }
}), postgresTestTimeout);
integration('real Phase 5 race: password change commits while verification is outside the lock', () => fixture(async (db, others, _owner, setup, wait) => {
    const entered = gate(), release = gate(), work = createPasswordWork(setup.config), runtime = createRuntime({ database: db, ...setup }), services = runtime.forRequest('127.0.0.1');
    const auth = createAuthenticationService({ database: db, ...setup, logger: services.logger, sessions: services.sessions, limiter: runtime.limiter, passwordWork: { dummy: () => work.dummy(), run: async (operation) => { const result = await work.run(operation); entered.release(); await wait(release.promise, 'verification release'); return result; } } });
    const pending = auth.login({ username: 'member', password }, 'normal', { ip: '127.0.0.1' }).then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    try {
        await wait(Promise.race([entered.promise, pending.then(r => { throw r.error ?? Error('Login ended before verification barrier'); })]), 'verified password');
        const other = createRuntime({ database: others[0], ...setup }).forRequest('127.0.0.2');
        await wait(other.accounts.update(IT, MEMBER, { password: 'Changed fixture password!' }), 'password reset commit');
        release.release();
        expect((await wait(pending, 'login settlement')).error).toBeInstanceOf(AuthenticationError);
        expect(await db.execute('SELECT * FROM sessions')).toEqual([]);
        expect((await db.execute('SELECT last_login_at FROM accounts WHERE uid=$1', [MEMBER]))[0].last_login_at).toBeNull();
    }
    finally {
        release.release();
        await pending;
    }
}), postgresTestTimeout);
