// Disposable HTTPS gateway fixture. All SQL owner control remains in the fixture process.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPair, SignJWT } from 'jose';
import type { Database, DatabaseTransaction } from '../core/lib/db.ts';
import type { phase5Fixture } from '../tests/helpers/phase5.ts';
import type { Application } from '../server/app.ts';
import type { AccessVerifier } from '../core/auth/cloudflare-access.ts';
import { createApp } from '../server/app.ts';
import { createCloudflareAccess } from '../core/auth/cloudflare-access.ts';
import { createDirectOverwatchAccess } from '../core/auth/overwatch-access.ts';
import { sameSecret } from '../core/lib/security.ts';
import { AuthorizationError } from '../core/errors/index.ts';
import { createLocalStorage } from '../adapters/storage/local.adapter.ts';
import { startBunServer } from '../adapters/hosting/bun-server/adapter.ts';
import { changeOverwatchMode } from '../scripts/overwatch-mode.ts';
import { readOverwatchPolicy } from '../core/auth/overwatch-policy.ts';
import { reviewedRuntimeGrants, quoteIdentifier } from '../scripts/database-admin.ts';
import { fixtureRoles } from '../tests/helpers/fixture-roles.ts';

type BrowserSetup = Awaited<ReturnType<typeof phase5Fixture>>;
type RemoteProfile = 'direct' | 'cloudflare';
interface RemoteBrowserAddress { readonly origin: string; readonly bypassOrigin: string; }
function browserTls(root: string): { key: ReturnType<typeof Bun.file>; cert: ReturnType<typeof Bun.file> } {
  const windowsOpenSsl = 'C:/Program Files/Git/usr/bin/openssl.exe';
  const executable = process.platform === 'win32' && existsSync(windowsOpenSsl) ? windowsOpenSsl : 'openssl';
  const key = join(root, 'localhost.key'), cert = join(root, 'localhost.crt');
  execFileSync(executable, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key,
    '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore', timeout: 10000 });
  return { key: Bun.file(key), cert: Bun.file(cert) };
}
function headDatabase(owner: Database, role: string): Database {
  function transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return owner.transaction(async function asHead(tx): Promise<T> {
      try { await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role)); return await operation(tx); }
      catch (error) { throw error; }
    });
  }
  return { transaction, execute: (query, parameters) => transaction(tx => tx.execute(query, parameters)), nextCounter: name => transaction(tx => tx.nextCounter(name)) };
}
export async function withRemoteBrowserServer(owner: Database, schema: string, suppliedSetup: BrowserSetup, root: string,
  profile: RemoteProfile, use: (address: RemoteBrowserAddress) => Promise<void>): Promise<void> {
  const setup = { ...suppliedSetup, config: structuredClone(suppliedSetup.config) };
  const roles = fixtureRoles(owner), role = 'dovetail_browser_head_' + crypto.randomUUID().replaceAll('-', '');
  await roles.create(owner, role, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
  try {
    await reviewedRuntimeGrants(owner, schema, role);
    const policy = await readOverwatchPolicy(owner), audience = crypto.randomUUID();
    const intent = { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'wireless', headRole: role, audience, gatewayProfile: profile } as const;
    const preview = await changeOverwatchMode(owner, setup.config, setup.sessionSecret, intent);
    if (preview.apply) throw new Error('Expected wireless browser preview');
    await changeOverwatchMode(owner, setup.config, setup.sessionSecret, { ...intent, apply: true, confirmation: preview.confirmation });
    setup.config.overwatch = { mode: 'wireless', duty: 'head', installationId: policy.installationId, audience, gateway: profile };
    setup.config.session.cookie = { ...setup.config.session.cookie, secure: true, name: '__Host-dovetail_overwatch' };
    setup.config.session.development.insecureLocalhost = false;
    const proxySecret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    const tls = browserTls(root);
    let app: Application | undefined, origin = '', access: AccessVerifier | undefined;
    function canonicalRequest(request: Request): Request {
      const url = new URL(request.url);
      return new Request(origin + url.pathname + url.search, request);
    }
    const host = startBunServer({ app: { fetch: function application(request, env): ReturnType<Application['fetch']> {
      if (!app) throw new Error('Remote fixture not ready');
      return app.fetch(canonicalRequest(request), env);
    } }, registry: setup.registry, itPath: setup.it.loginPath, port: 0,
      clientRoot: fileURLToPath(new URL('../dist/client/', import.meta.url)),
      authorizeRequest: async function originAdmission(request): Promise<string | null> {
        try {
          if (!sameSecret(proxySecret, request.headers.get('x-dovetail-browser-proxy')) || !access) throw new AuthorizationError('DENY_PROTECTED_IT');
          return await access(canonicalRequest(request));
        } catch (error) { throw error; }
      } });
    let gatewayToken: string | undefined;
    const gateway = Bun.serve({ hostname: '127.0.0.1', port: 0, tls,
      async fetch(request): Promise<Response> {
        try {
          const headers = new Headers(request.headers), url = new URL(request.url);
          if (url.origin !== origin) return new Response('Wrong fixture origin', { status: 403 });
          headers.set('x-dovetail-browser-proxy', proxySecret);
          if (profile === 'cloudflare') {
            if (!gatewayToken) return new Response('Gateway unavailable', { status: 503 });
            headers.set('cf-access-jwt-assertion', gatewayToken);
            headers.set('x-dovetail-origin-secret', setup.sessionSecret);
          }
          const forwarded = new Request('http://localhost:' + host.port + url.pathname + url.search, new Request(request, { headers }));
          return await fetch(forwarded, { redirect: 'manual' });
        } catch (error) { throw error; }
      } });
    try {
      origin = 'https://localhost:' + gateway.port;
      if (profile === 'cloudflare') {
        const issuer = 'https://browser-fixture.cloudflareaccess.com', accessAudience = 'a'.repeat(64);
        const { publicKey, privateKey } = await generateKeyPair('RS256');
        gatewayToken = await new SignJWT({ type: 'app', email: 'operator@example.test' }).setProtectedHeader({ alg: 'RS256', kid: 'browser' })
          .setIssuer(issuer).setAudience(accessAudience).setSubject('browser-operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
        access = createCloudflareAccess({ issuer, audience: accessAudience, origin, originSecret: setup.sessionSecret,
          keys: async function fixtureKey(): Promise<CryptoKey> { return publicKey; } });
      } else access = createDirectOverwatchAccess(origin);
      const storage = createLocalStorage({ root, secret: setup.sessionSecret, origin, maximumBytes: 1024 });
      app = createApp({ database: headDatabase(owner, role), ...setup, origin, storage, access, mode: 'production' });
      await use({ origin, bypassOrigin: 'http://localhost:' + host.port });
    } catch (error) { throw error; } finally { await gateway.stop(true); await host.stop(true); }
  } catch (error) { throw error; } finally {
    for (const kind of ['TABLES', 'SEQUENCES', 'ROUTINES'])
      await owner.execute('REVOKE ALL ON ALL ' + kind + ' IN SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(role));
    await owner.execute('REVOKE ALL ON SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(role));
    await roles.drop(role);
  }
}
