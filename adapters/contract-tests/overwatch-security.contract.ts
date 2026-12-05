// These regressions run against both embedded and restricted real Postgres.
import { expect } from 'bun:test';
import { rejected } from './accounts.contract.ts';
import type { Database } from '../../core/lib/db.ts';
import { AuthorizationError } from '../../core/errors/index.ts';
import { createRuntime } from '../../server/runtime.ts';
import { recoverIt } from '../../scripts/it-recovery.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { phase5Fixture, httpClient, application, password, itCredentials, IT, MEMBER, totp } from '../../tests/helpers/phase5.ts';

export async function runItGateIsolationContract(owner: Database): Promise<void> {
    try {
        const fixture = await phase5Fixture(owner);
        const allowedIp = '127.0.0.1', rejectedIp = '127.0.0.2';
        fixture.config.http.itIpAllowlist = [allowedIp];
        await withRuntimeDatabase(owner, async function checkGates(db): Promise<void> {
            try {
                const app = application(db, fixture), path = itCredentials.loginPath + '/session';
                const blocked = httpClient(app, fixture.origin, rejectedIp);
                const wrongSecret = httpClient(app, fixture.origin, allowedIp);
                const attempts = fixture.config.roles.lockout.failedAttempts;
                for (let attempt = 0; attempt < attempts; attempt++) {
                    expect((await blocked.login('IT', password, path)).response.status).toBe(401);
                    expect((await wrongSecret.login('IT', password, path, attempt % 2 === 0 ? {} : { secret: 'wrong-secret' })).response.status).toBe(401);
                }
                expect((await wrongSecret.login('IT', password, path)).response.status).toBe(429);
                const [seat] = await db.execute<{ failed_attempts: number; locked_until: Date | null }>('SELECT failed_attempts,locked_until FROM accounts WHERE uid=$1', [IT]);
                expect(seat).toEqual({ failed_attempts: 0, locked_until: null });
                expect(await db.execute('SELECT id FROM sessions WHERE account_uid=$1', [IT])).toHaveLength(0);
                expect(await db.execute("SELECT id FROM logs WHERE action='login_failed'")).toHaveLength(attempts * 2);
                // A different allowed source proves the account budget was not consumed.
                fixture.config.http.itIpAllowlist.push('127.0.0.3');
                const valid = httpClient(application(db, fixture), fixture.origin, '127.0.0.3');
                expect((await valid.login('IT', password, path, { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(200);
                // Include the successful control above in this test's account budget.
                fixture.config.limits.overrides.requests = { perKey: null, itLogin: { account: attempts + 1 } };
                fixture.config.http.itIpAllowlist.push('127.0.0.4');
                const gatedFailure = httpClient(application(db, fixture), fixture.origin, '127.0.0.4');
                for (let attempt = 0; attempt < attempts; attempt++) {
                    expect((await gatedFailure.login('IT', 'incorrect-password', path, { secret: itCredentials.loginSecret, totp: '000000' })).response.status).toBe(401);
                }
                const [lockedSeat] = await db.execute<{ failed_attempts: number; locked: boolean }>('SELECT failed_attempts,locked_until>clock_timestamp() AS locked FROM accounts WHERE uid=$1', [IT]);
                expect(lockedSeat).toEqual({ failed_attempts: attempts, locked: true });
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
}

export async function runAccountSessionBoundaryContract(owner: Database): Promise<void> {
    try {
        const fixture = await phase5Fixture(owner);
        await withRuntimeDatabase(owner, async function checkAccountSessions(db): Promise<void> {
            try {
                const app = application(db, fixture), requestServices = createRuntime({ database: db, ...fixture }).forRequest('127.0.0.1');
                const [seat] = await db.execute<{ hash: string }>('SELECT password_hash AS hash FROM accounts WHERE uid=$1', [IT]);
                for (const operation of ['logout-all', 'logout', 'reset'] as const) {
                    const issued = await requestServices.sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch' });
                    const client = httpClient(app);
                    client.cookies.set('dovetail_session', issued.token);
                    const sessionResponse = await client.request('/api/auth/session');
                    const sessionPayload: unknown = await sessionResponse.json();
                    if (!sessionPayload || typeof sessionPayload !== 'object' || !('data' in sessionPayload) || !sessionPayload.data || typeof sessionPayload.data !== 'object' || !('csrfToken' in sessionPayload.data) || typeof sessionPayload.data.csrfToken !== 'string') throw new Error('Expected session CSRF proof');
                    const received = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
                    const input = operation !== 'reset' ? { username: 'must-not-create', password, role: 'admin' } : { username: 'must-not-update' };
                    const stream = new ReadableStream<Uint8Array>({ async pull(controller): Promise<void> {
                        try {
                            received.resolve();
                            await release.promise;
                            controller.enqueue(new TextEncoder().encode(JSON.stringify(input)));
                            controller.close();
                        } catch (error) { controller.error(error); throw error; }
                    } }, { highWaterMark: 0 });
                    const path = operation !== 'reset' ? '/api/accounts' : '/api/accounts/' + MEMBER;
                    const pending = Promise.resolve(app.fetch(new Request(fixture.origin + path, { method: operation !== 'reset' ? 'POST' : 'PATCH', headers: { cookie: 'dovetail_session=' + issued.token, origin: fixture.origin, 'content-type': 'application/json', 'x-csrf-token': sessionPayload.data.csrfToken }, body: stream }), { clientIp: '127.0.0.1' }));
                    try {
                        await Promise.race([received.promise, pending.then(function unexpectedResponse(): never { throw new Error('Request completed before body barrier'); })]);
                        if (operation === 'logout-all') await requestServices.sessions.revokeAll(IT);
                        else if (operation === 'logout') expect((await client.request('/api/auth/logout', 'POST', {}, { 'x-csrf-token': sessionPayload.data.csrfToken })).status).toBe(200);
                        else {
                            const intent = { operation: 'reset', uid: IT, expectedGeneration: '1' } as const;
                            const preview = await recoverIt(owner, fixture.config, intent);
                            await recoverIt(owner, fixture.config, { ...intent, apply: true, confirmation: preview.confirmation });
                        }
                        release.resolve();
                        expect((await pending).status).toBe(403);
                        expect(await db.execute("SELECT uid FROM accounts WHERE username IN ('must-not-create','must-not-update')")).toHaveLength(0);
                        expect(await db.execute("SELECT id FROM logs WHERE outcome='success' AND session_id=$1 AND module='accounts'", [issued.session.id])).toHaveLength(0);
                        await rejected(requestServices.accounts.list(IT, {}, { sessionId: issued.session.id }), AuthorizationError);
                        await rejected(requestServices.accounts.delete(IT, MEMBER, { sessionId: issued.session.id }), AuthorizationError);
                    } finally { release.resolve(); await pending; }
                }
                const valid = await requestServices.sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch' });
                expect((await requestServices.accounts.get(IT, MEMBER, { sessionId: valid.session.id })).uid).toBe(MEMBER);
                await rejected(requestServices.accounts.get(MEMBER, MEMBER, { sessionId: valid.session.id }), AuthorizationError);
                await rejected(requestServices.accounts.list(IT, {}, { sessionId: 'missing-session' }), AuthorizationError);
                await db.execute('UPDATE sessions SET idle_expires_at=clock_timestamp() WHERE id=$1', [valid.session.id]);
                await rejected(requestServices.accounts.update(IT, MEMBER, { username: 'expired-write' }, { sessionId: valid.session.id }), AuthorizationError);
                // Trusted host callers without HTTP sessions retain the existing service contract.
                expect((await requestServices.accounts.update(IT, MEMBER, { username: 'trusted-write' })).username).toBe('trusted-write');
            } catch (error) { throw error; }
        });
    } catch (error) { throw error; }
}
