import { expect } from 'bun:test';
import type { Database, DatabaseTransaction } from '../../core/lib/db.ts';
import type { ModeIntent, ModeResult } from '../../scripts/overwatch-mode.ts';
import { changeOverwatchMode } from '../../scripts/overwatch-mode.ts';
import { reviewedRuntimeGrants, quoteIdentifier } from '../../scripts/database-admin.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { createRuntime } from '../../server/runtime.ts';
import { createApp } from '../../server/app.ts';
import { createServer } from '../../server/factory.ts';
import { createAccountService } from '../../core/accounts/account.service.ts';
import { createCloudflareAccess } from '../../core/auth/cloudflare-access.ts';
import { createDirectOverwatchAccess } from '../../core/auth/overwatch-access.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { fixtureRoles } from '../../tests/helpers/fixture-roles.ts';
import { phase5Fixture, httpClient, phase5Config, IT, MEMBER, password, secret, itCredentials, totp } from '../../tests/helpers/phase5.ts';
import { generateKeyPair, SignJWT } from 'jose';
import { rejected } from './accounts.contract.ts';
import { publicApiSchemas } from '../../core/lib/validate.ts';
import { png } from '../../tests/helpers/phase4.ts';
import { csrfKey, csrfToken } from '../../core/session/tokens.ts';

async function cutover(owner: Database, input: ModeIntent): Promise<ModeResult> {
  try {
    const preview = await changeOverwatchMode(owner, phase5Config(), secret, input);
    if (preview.apply) throw new Error('Expected preview');
    return await changeOverwatchMode(owner, phase5Config(), secret, { ...input, apply: true, confirmation: preview.confirmation });
  } catch (error) { throw error; }
}

function runtimeRole(owner: Database, role: string): Database {
  function transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return owner.transaction(async function roleTransaction(tx): Promise<T> {
      try { await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role)); return await operation(tx); }
      catch (error) { throw error; }
    });
  }
  return { transaction, execute: (query, args) => transaction(tx => tx.execute(query, args)), nextCounter: name => transaction(tx => tx.nextCounter(name)) };
}

export async function runHeadlessContract(owner: Database): Promise<void> {
  try {
    const fixture = await phase5Fixture(owner), policy = await readOverwatchPolicy(owner);
    await withRuntimeDatabase(owner, async function verifyHeadless(runtime): Promise<void> {
      try {
        const local = createRuntime({ database: runtime, ...fixture }).forRequest('127.0.0.1');
        const [seat] = await owner.execute<{ hash: string }>('SELECT password_hash AS hash FROM accounts WHERE uid=$1', [IT]);
        const issued = await local.sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch' });
        expect(issued.session.installationId).toBe(policy.installationId);
        expect(issued.session.audience).toBe('local');
        const member = httpClient(createApp({ database: runtime, ...fixture }));
        expect((await member.login()).response.status).toBe(200);
        const memberToken = member.cookies.get('dovetail_session');
        if (!memberToken) throw new Error('Expected member token');
        const intent = { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'headless' } satisfies ModeIntent;
        const preview = await changeOverwatchMode(owner, fixture.config, secret, intent);
        expect(await readOverwatchPolicy(owner)).toEqual(policy);
        if (preview.apply) throw new Error('Expected read-only preview');
        await changeOverwatchMode(owner, fixture.config, secret, { ...intent, apply: true, confirmation: preview.confirmation });
        await rejected(changeOverwatchMode(owner, fixture.config, secret, { ...intent, apply: true, confirmation: preview.confirmation }));
        const config = phase5Config(); config.overwatch.mode = 'headless';
        const app = createApp({ database: runtime, ...fixture, config, it: undefined });
        const stale = httpClient(app); stale.cookies.set('dovetail_session', issued.token);
        for (const path of ['/api/auth/session', '/api/accounts', '/api/modules/news/posts', '/api/posts/unknown', '/api/uploads/unknown/complete']) {
          stale.cookies.set('dovetail_session', issued.token);
          expect((await stale.request(path, path.endsWith('/complete') ? 'POST' : 'GET', path.endsWith('/complete') ? {} : undefined)).status).toBe(401);
        }
        expect((await httpClient(app).request('/api/overwatch/logs')).status).toBe(404);
        expect((await httpClient(app).request(itCredentials.loginPath + '/session', 'POST', {})).status).toBe(404);
        expect(await runtime.execute("SELECT uid FROM accounts WHERE role='IT'")).toHaveLength(0);
        expect(await runtime.execute("SELECT id FROM sessions WHERE role='IT'")).toHaveLength(0);
        await rejected(runtime.execute("INSERT INTO sessions(id,actor_uid,account_uid,role,idle_expires_at,absolute_expires_at) VALUES ('forged',$1,$1,'IT',now()+interval '1 hour',now()+interval '1 hour')", [IT]));
        expect(await runtime.execute("UPDATE accounts SET password_hash='$argon2id$forged' WHERE uid=$1 RETURNING uid", [IT])).toHaveLength(0);
        await rejected(createAccountService({ database: owner, config }).list(IT));
        const ordinary = httpClient(app); ordinary.cookies.set('dovetail_session', memberToken);
        expect((await ordinary.request('/api/auth/session')).status).toBe(200);
        const proof = await httpClient(app).request('/api/modules');
        expect(await proof.text()).not.toContain('it-dashboard');
        const current = await readOverwatchPolicy(owner);
        await cutover(owner, { installationId: policy.installationId, expectedEpoch: current.authorityEpoch, mode: 'local' });
        await rejected(local.sessions.validate(issued.token));
        expect((await owner.execute<{ count: number }>("SELECT count(*)::integer AS count FROM accounts WHERE role='IT'"))[0].count).toBe(1);
      } catch (error) { throw error; }
    });
  } catch (error) { throw error; }
}

export async function runWirelessContract(owner: Database): Promise<void> {
  try {
    const fixture = await phase5Fixture(owner), policy = await readOverwatchPolicy(owner), headRole = 'dovetail_head_' + crypto.randomUUID().replaceAll('-', '');
    const roles = fixtureRoles(owner), [{ schema }] = await owner.execute<{ schema: string }>('SELECT current_schema() AS schema');
    await roles.create(owner, headRole, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
    try {
      await reviewedRuntimeGrants(owner, schema, headRole);
      const audience = crypto.randomUUID();
      await cutover(owner, { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'wireless', headRole, audience, gatewayProfile: 'cloudflare' });
      await withRuntimeDatabase(owner, async function verifyWireless(site): Promise<void> {
        try {
          const headDb = runtimeRole(owner, headRole), origin = 'https://head.example', issuer = 'https://fixture.cloudflareaccess.com', accessAudience = 'a'.repeat(64);
          const startup = await createServer({ DATABASE_URL: 'fixture-injected', APP_ORIGIN: origin, SESSION_SECRET: secret,
            DOVETAIL_DATABASE_SCHEMA: schema, DOVETAIL_OVERWATCH_MODE: 'wireless', DOVETAIL_RUNTIME_DUTY: 'head',
            DOVETAIL_OVERWATCH_GATEWAY: 'cloudflare',
            DOVETAIL_INSTALLATION_ID: policy.installationId, DOVETAIL_MANAGEMENT_AUDIENCE: audience,
            IT_LOGIN_PATH: itCredentials.loginPath, IT_LOGIN_SECRET: itCredentials.loginSecret, IT_TOTP_SECRET: itCredentials.totpSecret,
            CLOUDFLARE_ACCESS_ISSUER: issuer, CLOUDFLARE_ACCESS_AUDIENCE: accessAudience, CLOUDFLARE_ORIGIN_SECRET: secret },
            { dependencies: { database: function headAdapter(): import('../../core/lib/db.ts').DatabaseAdapter { return { ...headDb, close: async function close(): Promise<void> { /* Fixture owns the connection. */ } }; },
              registry: async function modules(): Promise<typeof fixture.registry> { return fixture.registry; }, storage: function files(): typeof fixture.storage { return fixture.storage; } } });
          expect(startup.itPath).toBe(itCredentials.loginPath);
          await startup.close();
          const { privateKey, publicKey } = await generateKeyPair('RS256');
          const jwt = await new SignJWT({ type: 'app', email: 'operator@example.test' }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
            .setIssuer(issuer).setAudience(accessAudience).setSubject('operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
          const access = createCloudflareAccess({ issuer, audience: accessAudience, origin, originSecret: secret,
            keys: async function key(): Promise<CryptoKey> { return publicKey; } });
          const config = phase5Config(); config.overwatch = { mode: 'wireless', duty: 'head', installationId: policy.installationId, audience, gateway: 'cloudflare' };
          config.session.cookie = { ...config.session.cookie, secure: true, name: '__Host-dovetail_overwatch' };
          config.session.development.insecureLocalhost = false;
          await createRuntime({ database: headDb, ...fixture, config, origin, access }).admission('127.0.0.1');
          const head = createApp({ database: headDb, ...fixture, config, origin, access });
          const gatewayHeaders = { 'cf-access-jwt-assertion': jwt, 'x-dovetail-origin-secret': secret };
          const operator = httpClient(head, origin, '127.0.0.1', gatewayHeaders);
          expect((await operator.request('/api/modules')).status).toBe(401);
          expect((await operator.request('/api/auth/login', 'POST', { username: 'member', password })).status).toBe(404);
          expect((await headDb.execute('SELECT id FROM sessions WHERE account_uid IS NULL'))).toHaveLength(0);
          expect((await operator.login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(200);
          expect((await operator.request('/api/overwatch/logs')).status).toBe(200);
          expect((await httpClient(head, origin).request('/api/auth/session')).status).toBe(403);
          const token = operator.cookies.get('__Host-dovetail_overwatch');
          if (!token) throw new Error('Expected private session');
          const otherJwt = await new SignJWT({ type: 'app', email: 'second@example.test' }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
            .setIssuer(issuer).setAudience(accessAudience).setSubject('second-operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
          const otherOperator = httpClient(head, origin, '127.0.0.1', { ...gatewayHeaders, 'cf-access-jwt-assertion': otherJwt });
          otherOperator.cookies.set('__Host-dovetail_overwatch', token);
          expect((await otherOperator.request('/api/overwatch/logs')).status).toBe(401);
          const siteConfig = phase5Config(); siteConfig.overwatch = { mode: 'wireless', duty: 'site', installationId: policy.installationId };
          const publicApp = createApp({ database: site, ...fixture, config: siteConfig, it: undefined });
          const attacker = httpClient(publicApp); attacker.cookies.set('dovetail_session', token);
          expect((await attacker.request('/api/accounts')).status).toBe(401);
          expect(await site.execute("SELECT uid FROM accounts WHERE role='IT'")).toHaveLength(0);
          expect(await site.execute("SELECT id FROM sessions WHERE role='IT'")).toHaveLength(0);
          expect(await site.execute('SELECT id FROM logs WHERE source_role=$1', [headRole])).toHaveLength(0);
          await site.execute("INSERT INTO logs(action,outcome,source_role) VALUES ('forged_source','success',$1)", [headRole]);
          expect((await owner.execute<{ source: string }>("SELECT source_role AS source FROM logs WHERE action='forged_source'"))[0].source).toBe('dovetail_runtime');
          await rejected(site.execute("INSERT INTO logs(action,outcome,event_kind) VALUES ('private_spoof','success','it_action')"));
          await rejected(headDb.execute('DELETE FROM overwatch_policy'));
          await rejected(site.execute('UPDATE overwatch_policy SET authority_epoch=authority_epoch+1'));
          const current = await readOverwatchPolicy(owner);
          await rejected(changeOverwatchMode(owner, fixture.config, secret, { installationId: policy.installationId,
            expectedEpoch: current.authorityEpoch, mode: 'wireless', headRole, audience: crypto.randomUUID(), gatewayProfile: 'cloudflare' }));
          await cutover(owner, { installationId: policy.installationId, expectedEpoch: current.authorityEpoch, mode: 'headless' });
          expect(await headDb.execute('SELECT uid FROM accounts')).toHaveLength(0);
          await rejected(headDb.execute("INSERT INTO posts(uid,module,creator_uid,data_type,data) VALUES ('stale','news',$1,'string','\"forbidden\"')", [IT]));
          expect((await operator.request('/api/accounts')).ok).toBe(false);
        } catch (error) { throw error; }
      });
    } finally {
      await owner.execute('REVOKE ALL ON ALL TABLES IN SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(headRole));
      await owner.execute('REVOKE ALL ON ALL SEQUENCES IN SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(headRole));
      await owner.execute('REVOKE ALL ON ALL ROUTINES IN SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(headRole));
      await owner.execute('REVOKE ALL ON SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(headRole));
      await roles.drop(headRole);
    }
  } catch (error) { throw error; }
}

export async function runDirectHeadContract(owner: Database): Promise<void> {
  try {
    const fixture = await phase5Fixture(owner), policy = await readOverwatchPolicy(owner);
    const headRole = 'dovetail_head_' + crypto.randomUUID().replaceAll('-', '');
    const roles = fixtureRoles(owner), [{ schema }] = await owner.execute<{ schema: string }>('SELECT current_schema() AS schema');
    const headRoles = [headRole];
    await roles.create(owner, headRole, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
    try {
      await reviewedRuntimeGrants(owner, schema, headRole);
      const audience = crypto.randomUUID();
      await cutover(owner, { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'wireless', headRole, audience, gatewayProfile: 'direct' });
      await withRuntimeDatabase(owner, async function directScope(site): Promise<void> {
        try {
          const headDb = runtimeRole(owner, headRole), origin = 'https://head.example';
          let closed = 0;
          const environment = { DATABASE_URL: 'fixture-injected', APP_ORIGIN: origin, SESSION_SECRET: secret,
            DOVETAIL_DATABASE_SCHEMA: schema, DOVETAIL_OVERWATCH_MODE: 'wireless', DOVETAIL_RUNTIME_DUTY: 'head',
            DOVETAIL_OVERWATCH_GATEWAY: 'direct', DOVETAIL_INSTALLATION_ID: policy.installationId, DOVETAIL_MANAGEMENT_AUDIENCE: audience,
            IT_LOGIN_PATH: itCredentials.loginPath, IT_LOGIN_SECRET: itCredentials.loginSecret, IT_TOTP_SECRET: itCredentials.totpSecret };
          const dependencies = { database: function headAdapter(): import('../../core/lib/db.ts').DatabaseAdapter {
            return { ...headDb, close: async function close(): Promise<void> { closed++; } };
          }, registry: async function modules(): Promise<typeof fixture.registry> { return fixture.registry; }, storage: function files(): typeof fixture.storage { return fixture.storage; } };
          const startup = await createServer(environment, { dependencies });
          expect(startup.itPath).toBe(itCredentials.loginPath);
          await startup.close();
          expect(closed).toBe(1);
          await rejected(createServer({ ...environment, DOVETAIL_OVERWATCH_GATEWAY: 'cloudflare',
            CLOUDFLARE_ACCESS_ISSUER: 'https://fixture.cloudflareaccess.com', CLOUDFLARE_ACCESS_AUDIENCE: 'a'.repeat(64), CLOUDFLARE_ORIGIN_SECRET: secret }, { dependencies }));
          expect(closed).toBe(2);
          const config = phase5Config(); config.overwatch = { mode: 'wireless', duty: 'head', installationId: policy.installationId, audience, gateway: 'direct' };
          config.session.cookie = { ...config.session.cookie, secure: true, name: '__Host-dovetail_overwatch' };
          config.session.development.insecureLocalhost = false;
          const runtime = createRuntime({ database: headDb, ...fixture, config, origin, access: createDirectOverwatchAccess(origin) });
          expect(function forgedOperator(): void { runtime.forRequest('127.0.0.1', 'a'.repeat(64)); }).toThrow();
          const app = createApp({ database: headDb, ...fixture, config, origin, access: createDirectOverwatchAccess(origin) });
          const operator = httpClient(app, origin);
          expect((await operator.request('/api/auth/session')).status).toBe(200);
          expect((await operator.request('/api/overwatch/logs')).status).toBe(401);
          expect((await operator.request('/api/auth/login', 'POST', { username: 'member', password })).status).toBe(404);
          expect((await operator.login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: 'bad-code' })).response.status).toBe(401);
          expect((await operator.login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(200);
          expect((await operator.request('/api/overwatch/logs')).status).toBe(200);
          const sessions = await owner.execute<{ operator: string | null; audience: string }>("SELECT operator_ref AS operator,audience FROM sessions WHERE role='IT'");
          expect(sessions).toEqual([{ operator: null, audience }]);
          expect(await owner.execute('SELECT id FROM logs WHERE source_role=$1 AND session_id IS NOT NULL AND operator_ref IS NULL', [headRole])).not.toHaveLength(0);
          await rejected(headDb.execute("INSERT INTO sessions(id,actor_uid,account_uid,role,idle_expires_at,absolute_expires_at,operator_ref) VALUES ('forged',$1,$1,'IT',now()+interval '1 hour',now()+interval '1 hour',$2)", [IT, 'a'.repeat(64)]));
          expect(await site.execute("SELECT uid FROM accounts WHERE role='IT'")).toHaveLength(0);
          expect((await httpClient(app, 'https://preview.vercel.app').request('/api/auth/session')).status).toBe(403);
          const current = await readOverwatchPolicy(owner);
          await rejected(changeOverwatchMode(owner, fixture.config, secret, { installationId: policy.installationId, expectedEpoch: current.authorityEpoch,
            mode: 'wireless', headRole, audience: crypto.randomUUID(), gatewayProfile: 'cloudflare' }));
          let activeApp = app, activeOperator = operator, activeDb = headDb, activeRole = headRole;
          const { privateKey, publicKey } = await generateKeyPair('RS256');
          const issuer = 'https://fixture.cloudflareaccess.com', accessAudience = 'a'.repeat(64);
          const jwt = await new SignJWT({ type: 'app', email: 'operator@example.test' }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
            .setIssuer(issuer).setAudience(accessAudience).setSubject('operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
          async function prepare(): Promise<ReturnType<typeof publicApiSchemas.upload.parse>['data']> {
            try { return publicApiSchemas.upload.parse(await (await activeOperator.request('/api/uploads/prepare', 'POST', { module: 'news', input: { dataType: 'image', visibility: 'owner' } })).json()).data; }
            catch (error) { throw error; }
          }
          const attachedIntent = await prepare();
          const [{ staging }] = await owner.execute<{ staging: string }>('SELECT staging_key AS staging FROM storage_objects WHERE id=$1', [attachedIntent.id]);
          fixture.objects.set(staging, png);
          const attached = publicApiSchemas.post.parse(await (await activeOperator.request('/api/uploads/' + attachedIntent.id + '/complete', 'POST', {})).json()).data;
          for (const gateway of ['cloudflare', 'direct'] as const) {
            const pending = await prepare();
            const download = publicApiSchemas.download.parse(await (await activeOperator.request('/api/posts/' + attached.uid + '/download')).json()).data.url;
            const selected = publicApiSchemas.post.parse(await (await activeOperator.request('/api/modules/news/posts', 'POST', { dataType: 'string', data: 'profile cutover', visibility: 'owner' })).json()).data;
            await activeOperator.request('/api/posts/' + selected.uid, 'DELETE', { expectedRevision: selected.revision });
            const cleanup = publicApiSchemas.cleanupPreview.parse(await (await activeOperator.request('/api/overwatch/cleanup/preview', 'POST', { selection: { posts: [selected.uid] } })).json()).data;
            const previousOperator = activeOperator, previousDb = activeDb;
            const oldToken = activeOperator.cookies.get('__Host-dovetail_overwatch');
            if (!oldToken) throw new Error('Expected active head token');
            const nextRole = 'dovetail_head_' + crypto.randomUUID().replaceAll('-', ''), nextAudience = crypto.randomUUID();
            await roles.create(owner, nextRole, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS'); headRoles.push(nextRole);
            await reviewedRuntimeGrants(owner, schema, nextRole);
            const before = await readOverwatchPolicy(owner), intent = { installationId: policy.installationId, expectedEpoch: before.authorityEpoch,
              mode: 'wireless', headRole: nextRole, audience: nextAudience, gatewayProfile: gateway } as const;
            // A profile change cannot reuse the old SQL identity or management audience.
            await rejected(changeOverwatchMode(owner, fixture.config, secret, { ...intent, headRole: activeRole }));
            await rejected(changeOverwatchMode(owner, fixture.config, secret, { ...intent, audience: before.managementAudience ?? '' }));
            const preview = await changeOverwatchMode(owner, fixture.config, secret, intent);
            if (preview.apply) throw new Error('Expected profile preview');
            await rejected(changeOverwatchMode(owner, fixture.config, secret, { ...intent, gatewayProfile: gateway === 'direct' ? 'cloudflare' : 'direct', apply: true, confirmation: preview.confirmation }));
            expect(await readOverwatchPolicy(owner)).toEqual(before);
            await changeOverwatchMode(owner, fixture.config, secret, { ...intent, apply: true, confirmation: preview.confirmation });
            await rejected(changeOverwatchMode(owner, fixture.config, secret, { ...intent, apply: true, confirmation: preview.confirmation }));
            expect(await previousDb.execute('SELECT uid FROM accounts')).toHaveLength(0);
            expect((await previousOperator.request('/api/overwatch/logs')).ok).toBe(false);
            const nextConfig = phase5Config(); nextConfig.overwatch = { mode: 'wireless', duty: 'head', installationId: policy.installationId, audience: nextAudience, gateway };
            nextConfig.session.cookie = { ...nextConfig.session.cookie, secure: true, name: '__Host-dovetail_overwatch' };
            nextConfig.session.development.insecureLocalhost = false;
            const access = gateway === 'direct' ? createDirectOverwatchAccess(origin) : createCloudflareAccess({ issuer, audience: accessAudience, origin, originSecret: secret,
              keys: async function key(): Promise<CryptoKey> { return publicKey; } });
            const headers: Readonly<Record<string, string>> = gateway === 'direct' ? {} : { 'cf-access-jwt-assertion': jwt, 'x-dovetail-origin-secret': secret };
            activeDb = runtimeRole(owner, nextRole); activeRole = nextRole;
            activeApp = createApp({ database: activeDb, ...fixture, config: nextConfig, origin, access });
            activeOperator = httpClient(activeApp, origin, '127.0.0.1', headers);
            activeOperator.cookies.set('__Host-dovetail_overwatch', oldToken);
            expect((await activeOperator.request('/api/overwatch/logs')).status).toBe(401);
            const operatorRef = await access(new Request(origin, { headers }));
            const [seat] = await owner.execute<{ hash: string }>('SELECT password_hash AS hash FROM accounts WHERE uid=$1', [IT]);
            const issued = await createRuntime({ database: activeDb, ...fixture, config: nextConfig, origin, access }).forRequest('127.0.0.1', operatorRef)
              .sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch', context: { operatorRef } });
            activeOperator.cookies.set('__Host-dovetail_overwatch', issued.token);
            activeOperator.setCsrf(await csrfToken(await csrfKey(secret), issued.session.id));
            expect((await activeOperator.request('/api/overwatch/logs')).status).toBe(200);
            const cookie = '__Host-dovetail_overwatch=' + issued.token;
            expect((await activeApp.fetch(new Request(download, { headers: { ...headers, cookie } }))).status).toBe(403);
            expect((await activeApp.fetch(new Request(pending.capability.url, { method: 'PUT', headers: { ...headers, ...pending.capability.headers, cookie, origin }, body: png }))).status).toBe(403);
            expect((await activeOperator.request('/api/uploads/' + pending.id + '/complete', 'POST', {})).status).toBe(400);
            expect((await activeOperator.request('/api/overwatch/cleanup/confirm', 'POST', { confirmation: cleanup.confirmation })).status).toBe(409);
            expect(await owner.execute('SELECT uid FROM posts WHERE uid=$1', [selected.uid])).toHaveLength(1);
            expect(await owner.execute('SELECT id FROM sessions WHERE id=$1 AND revoked_at IS NOT NULL', [issued.session.id])).toHaveLength(0);
          }
          const final = await readOverwatchPolicy(owner);
          await cutover(owner, { installationId: policy.installationId, expectedEpoch: final.authorityEpoch, mode: 'headless' });
          expect(await activeDb.execute('SELECT id FROM sessions')).toHaveLength(0);
          expect((await activeOperator.request('/api/overwatch/logs')).ok).toBe(false);
        } catch (error) { throw error; }
      });
    } finally {
      for (const role of headRoles.reverse()) {
        for (const kind of ['TABLES', 'SEQUENCES', 'ROUTINES'])
          await owner.execute('REVOKE ALL ON ALL ' + kind + ' IN SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(role));
        await owner.execute('REVOKE ALL ON SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(role));
        await roles.drop(role);
      }
    }
  } catch (error) { throw error; }
}
