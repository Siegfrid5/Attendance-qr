// Explicit Phase 5 acceptance extends the complete Storage contract on disposable hosted resources.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyHostedStorage } from './verify-storage.ts';
import type { HostedAcceptanceContext } from './verify-storage.ts';
import { hashPassword } from '../core/auth/password.ts';
import { createApp } from '../server/app.ts';
import { httpClient, password, itCredentials, totp } from '../tests/helpers/phase5.ts';
import { IT, MEMBER, OTHER, png, secret } from '../tests/helpers/phase4.ts';
import { cleanupStorage, storageReport } from '../core/storage/uploads.ts';
import { createRateLimiter } from '../core/rate-limits/limiter.ts';
export async function phase5HostedContract({ owner, runtime, fixture, storage, check }: HostedAcceptanceContext) {
    const config = structuredClone(fixture.config);
    config.limits.overrides.requests = { perKey: null };
    config.limits.overrides.sessions = { liveGuestCap: 1 };
    const hash = await hashPassword(password, config.roles.password);
    await owner.execute('UPDATE accounts SET password_hash=$1', [hash]);
    await owner.execute("UPDATE accounts SET username='member' WHERE uid=$1", [MEMBER]);
    const origin = 'https://dovetail-acceptance.invalid';
    const app = createApp({ database: runtime, config, registry: fixture.registry, storage, sessionSecret: secret, it: itCredentials, origin, storageOrigin: process.env.SUPABASE_URL });
    const member = httpClient(app, origin, '127.0.0.1'), it = httpClient(app, origin, '127.0.0.2');
    let textUid = '', fileUid = '';
    await check('Phase 5 public guest capacity fallback preserves independent sign-in', async () => {
        const first = httpClient(app, origin, '127.0.0.3'), anonymous = httpClient(app, origin, '127.0.0.4');
        assert.equal((await first.request('/api/modules')).status, 200);
        assert.equal((await anonymous.request('/api/modules')).status, 200);
        assert.equal(anonymous.cookies.has('__Host-dovetail_session'), false);
        assert.equal((await runtime.execute("SELECT value::text AS value FROM uid_counter WHERE name='guest'"))[0].value, '1');
        const denied = await app.fetch(new Request(origin + '/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member', password }) }), { clientIp: '127.0.0.4' });
        assert.equal(denied.status, 403);
    });
    await check('Phase 5 pooled login stores digests, renews cookies and restricts normal IT login', async () => {
        const result = await member.login();
        assert.equal(result.response.status, 200);
        assert.equal(result.payload.data.actor.uid, MEMBER);
        assert.equal(result.payload.data.token, undefined);
        const raw = member.cookies.get('__Host-dovetail_session')!;
        assert.equal(raw.length, 43);
        const rows = await runtime.execute<{
            id: string;
        }>('SELECT id FROM sessions WHERE account_uid=$1', [MEMBER]);
        assert.equal(rows[0].id.length, 64);
        assert(!JSON.stringify(await runtime.execute('SELECT * FROM logs')).includes(raw));
        assert((await member.request('/api/auth/session')).headers.getSetCookie().some(c => c.startsWith('__Host-dovetail_session=')));
        assert.equal((await httpClient(app, origin, '127.0.0.5').login('IT')).response.status, 401);
        assert.equal((await runtime.execute('SELECT failed_attempts FROM accounts WHERE uid=$1', [IT]))[0].failed_attempts, 0);
        assert.equal((await member.request('/api/overwatch/logs')).status, 403);
    });
    await check('Phase 5 DB-clock IT factors and atomic TOTP replay rejection', async () => { const code = await totp(owner), extra = { secret: itCredentials.loginSecret, totp: code }; assert.equal((await it.login('IT', password, itCredentials.loginPath + '/session', extra)).response.status, 200); assert.equal((await httpClient(app, origin, '127.0.0.6').login('IT', password, itCredentials.loginPath + '/session', extra)).response.status, 401); });
    await check('Phase 5 pooled coarse-window limits and rollback', async () => { const limiter = createRateLimiter({ database: runtime, secret, random: () => 1 }), rule = { windowSeconds: 900, maximum: 2 }; assert((await limiter.check('hosted', 'private-key', rule)).allowed); assert((await limiter.check('hosted', 'private-key', rule)).allowed); assert.equal((await limiter.check('hosted', 'private-key', rule)).allowed, false); const before = await runtime.execute('SELECT count(*)::text AS count FROM rate_windows'); await assert.rejects(() => runtime.transaction(async (tx) => { await limiter.consume(tx, 'hosted-rollback', 'key', rule); throw Error('injected rollback'); })); assert.deepEqual(await runtime.execute('SELECT count(*)::text AS count FROM rate_windows'), before); });
    await check('Phase 5 HTTP revisions, editor history and public visibility', async () => {
        const created = await member.request('/api/modules/news/posts', 'POST', { dataType: 'string', data: 'Hosted content', visibility: 'module' });
        assert.equal(created.status, 201);
        textUid = (await created.json()).data.uid;
        assert.equal((await member.request('/api/posts/' + textUid, 'PATCH', { expectedRevision: '1', input: { dataType: 'integer', data: 42, visibility: 'owner' } })).status, 200);
        assert.equal((await member.request('/api/posts/' + textUid, 'PATCH', { expectedRevision: '1', input: { dataType: 'string', data: 'stale', visibility: 'module' } })).status, 409);
        assert.equal((await member.request('/api/posts/' + textUid + '/versions')).status, 200);
        const anonymous = httpClient(app, origin, '127.0.0.7');
        assert.equal((await anonymous.request('/api/posts/' + textUid)).status, 403);
    });
    await check('Phase 5 signed upload, verification, private download and editor authorization', async () => {
        const prepared = await member.request('/api/uploads/prepare', 'POST', { module: 'news', input: { dataType: 'image', visibility: 'owner' } });
        assert.equal(prepared.status, 201);
        const intent = (await prepared.json()).data;
        assert((await fetch(intent.capability.url, { method: intent.capability.method, headers: { ...intent.capability.headers, 'content-type': 'image/png' }, body: png, signal: AbortSignal.timeout(30000) })).ok);
        const complete = await member.request('/api/uploads/' + intent.id + '/complete', 'POST', { mime: 'image/png' });
        assert.equal(complete.status, 200);
        fileUid = (await complete.json()).data.uid;
        const link = await member.request('/api/posts/' + fileUid + '/download');
        assert.equal(link.status, 200);
        const download = await fetch((await link.json()).data.url, { signal: AbortSignal.timeout(30000) });
        assert(download.ok);
        assert.deepEqual(new Uint8Array(await download.arrayBuffer()), png);
        assert.equal((await httpClient(app, origin, '127.0.0.8').request('/api/posts/' + fileUid + '/download')).status, 403);
    });
    await check('Phase 5 IT exact cleanup confirmations retain audits and release file accounting', async () => {
        assert.equal((await member.request('/api/posts/' + textUid, 'DELETE', { expectedRevision: '2' })).status, 200);
        assert.equal((await member.request('/api/posts/' + fileUid, 'DELETE', { expectedRevision: '1' })).status, 200);
        const preview = await it.request('/api/overwatch/cleanup/preview', 'POST', { selection: { posts: [textUid, fileUid] } });
        assert.equal(preview.status, 200);
        const confirmation = (await preview.json()).data.confirmation;
        assert.equal((await it.request('/api/overwatch/cleanup/confirm', 'POST', { confirmation })).status, 200);
        assert.equal((await it.request('/api/overwatch/cleanup/confirm', 'POST', { confirmation })).status, 404);
        assert((await runtime.execute('SELECT id FROM logs WHERE target_uid=$1', [fileUid])).length);
        await owner.execute("UPDATE storage_objects SET created_at=clock_timestamp()-interval '2 days',capability_expires_at=clock_timestamp()-interval '1 second',lease_until=NULL");
        assert.equal((await cleanupStorage({ database: runtime, config, storage })).failures.length, 0);
        assert.equal((await storageReport(runtime)).chargedBytes, '0');
        assert.equal((await runtime.execute('SELECT count(*)::integer AS count FROM posts'))[0].count, 0);
    });
    await check('Phase 5 committed revocation takes effect on next pooled validation', async () => { await owner.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE account_uid=$1', [MEMBER]); assert.equal((await member.request('/api/auth/session')).status, 401); assert.equal((await it.request('/api/overwatch/logs?limit=2')).status, 200); assert.equal((await runtime.execute('SELECT failed_attempts FROM accounts WHERE uid=$1', [OTHER]))[0].failed_attempts, 0); });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await verifyHostedStorage(process.env, { phase: 'phase5', extend: phase5HostedContract });
    }
    catch {
        console.error('Phase 5 hosted acceptance failed; see sanitized .local/phase5-hosted.json.');
        process.exitCode = 1;
    }
}
