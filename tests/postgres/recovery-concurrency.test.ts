// Named barriers use the existing overall real-Postgres test budget, never polling or sleeps.
import { test, expect } from 'bun:test';
import type { Database, DatabaseTransaction } from '../../core/lib/db.ts';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import { postgresTestTimeout, withRuntimeDatabase } from '../helpers/runtime.ts';
import { createReplacementItCredentials, phase5Fixture, itCredentials, password, IT, totp } from '../helpers/phase5.ts';
import { recoverIt } from '../../scripts/it-recovery.ts';
import { createRuntime } from '../../server/runtime.ts';
import { createAuthenticationService, createPasswordWork } from '../../core/auth/login.ts';
import { ACCOUNT_LOCK } from '../../core/session/session-manager.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw Error('CI REQUIRES TEST_DATABASE_URL: recovery races');
const integration = url ? test : test.skip;
const gate = () => { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; };
function deadline() {
    const end = performance.now() + postgresTestTimeout * .95;
    return async <T>(p: Promise<T>, name: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Recovery barrier timed out: ' + name)), Math.max(0, end - performance.now())); })]);
        }
        finally {
            clearTimeout(timer);
        }
    };
}
const settled = <T>(p: Promise<T>) => p.then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
integration('real Phase 6 race: transfer invalidates a verified in-flight old-generation login', async () => {
    const wait = deadline();
    await withPostgresSchema(url!, 'dovetail_recovery_race_', async (owner) => {
        const f = await phase5Fixture(owner), other = createFixtureConnection(owner, url!);
        const release = gate(), verified = gate();
        let pending: ReturnType<typeof settled> | undefined;
        try {
            await withRuntimeDatabase(owner, async (runtime) => { const services = createRuntime({ database: runtime, ...f }), request = services.forRequest('127.0.0.1'), work = createPasswordWork(f.config); const auth = createAuthenticationService({ database: runtime, ...f, logger: request.logger, sessions: request.sessions, limiter: services.limiter, passwordWork: { dummy: () => work.dummy(), run: async (operation) => { const result = await work.run(operation); verified.release(); await wait(release.promise, 'release verified old login'); return result; } } }); pending = settled(auth.login({ username: 'IT', password, secret: itCredentials.loginSecret, totp: await totp(owner) }, 'overwatch', { ip: '127.0.0.1' })); await wait(Promise.race([verified.promise, pending.then(() => { throw Error('Login finished before verification barrier'); })]), 'old password verified'); const input = { operation: 'transfer' as const, uid: IT, expectedGeneration: '1', username: 'new-owner', password: 'Replacement race password!', currentCredentials: itCredentials, replacementCredentials: createReplacementItCredentials() }; const preview = await recoverIt(other, f.config, input); await wait(recoverIt(other, f.config, { ...input, apply: true, confirmation: preview.confirmation }), 'transfer commit'); release.release(); expect((await wait(pending, 'old login settlement')).error).toBeInstanceOf(Error); expect(await owner.execute('SELECT id FROM sessions WHERE account_uid=$1', [IT])).toHaveLength(0); expect((await owner.execute('SELECT failed_attempts FROM accounts WHERE uid=$1', [IT]))[0].failed_attempts).toBe(0); });
        }
        finally {
            release.release();
            await pending;
            await other.close();
        }
    });
}, postgresTestTimeout);
integration('real Phase 6 race: concurrent reset confirmations cannot both commit', async () => {
    const wait = deadline();
    await withPostgresSchema(url!, 'dovetail_reset_race_', async (owner) => {
        const f = await phase5Fixture(owner), other = createFixtureConnection(owner, url!);
        const input = { operation: 'reset' as const, uid: IT, expectedGeneration: '1' }, preview = await recoverIt(owner, f.config, input);
        const entered = gate(), release = gate();
        let first: ReturnType<typeof settled> | undefined, second: ReturnType<typeof settled> | undefined;
        const paused: Database = { ...owner, transaction: callback => owner.transaction(async (tx) => {
                const wrapped: DatabaseTransaction = { ...tx, execute: async (query, args) => {
                        const rows = await tx.execute(query, args);
                        if (query.startsWith('UPDATE accounts SET username=')) {
                            entered.release();
                            await wait(release.promise, 'first reset commit release');
                        }
                        return rows as never;
                    } };
                return callback(wrapped);
            }) };
        try {
            first = settled(recoverIt(paused, f.config, { ...input, apply: true, confirmation: preview.confirmation }));
            await wait(Promise.race([entered.promise, first.then(() => { throw Error('First reset ended before mutation barrier'); })]), 'first reset holds account lock');
            const lockInvoked = gate();
            const observed: Database = { ...other, transaction: callback => other.transaction(tx => callback({ ...tx, execute: async (query, args) => {
                        if (query === ACCOUNT_LOCK)
                            lockInvoked.release();
                        return tx.execute(query, args) as never;
                    } })) };
            second = settled(recoverIt(observed, f.config, { ...input, apply: true, confirmation: preview.confirmation }));
            await wait(lockInvoked.promise, 'second reset requests real lock');
            release.release();
            expect((await wait(first, 'first reset settlement')).error).toBeUndefined();
            expect((await wait(second, 'second reset settlement')).error).toBeInstanceOf(Error);
            expect(await owner.execute("SELECT id FROM logs WHERE action='it_reset'")).toHaveLength(1);
        }
        finally {
            release.release();
            await Promise.allSettled([first, second]);
            await other.close();
        }
    });
}, postgresTestTimeout);
