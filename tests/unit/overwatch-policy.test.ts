import { test, expect } from 'bun:test';
import defaults from '../../dovetail.config.ts';
import { validateConfig, validateOverwatchPolicy } from '../../core/lib/validate.ts';
import type { OverwatchPolicy } from '../../core/lib/validate.ts';
import { createServer } from '../../server/factory.ts';
import { renderOverwatchApi } from '../../scripts/overwatch-api.ts';
import { readFile } from 'node:fs/promises';
import type { DatabaseAdapter } from '../../core/lib/db.ts';
import { catalogPrivilegesSql } from '../../scripts/database-privileges.ts';
import { createDirectOverwatchAccess } from '../../core/auth/overwatch-access.ts';

const installationId = '4ca43837-2498-4ca3-8a9c-29bd5f297bb3';
const policy = { installationId, mode: 'local', authorityEpoch: '1', managementAudience: 'local', siteRole: 'dovetail_runtime', headRole: null, gatewayProfile: null } satisfies OverwatchPolicy;

test('Overwatch configuration requires explicit supported placement', function supportedPlacement(): void {
  expect(validateConfig(defaults).overwatch).toEqual({ mode: 'local', duty: 'site' });
  expect(validateConfig({ ...defaults, overwatch: { mode: 'headless', duty: 'site' } }).overwatch.mode).toBe('headless');
  for (const gateway of ['direct', 'cloudflare'] as const)
    expect(validateConfig({ ...defaults, overwatch: { mode: 'wireless', duty: 'head', installationId, audience: installationId, gateway } }).overwatch.gateway).toBe(gateway);
  for (const overwatch of [undefined, {}, { mode: 'wireless', duty: 'site' },
    { mode: 'wireless', duty: 'head' }, { mode: 'local', duty: 'head' }, { mode: 'typo', duty: 'site' },
    { mode: 'local', duty: 'site', installationId: '' }, { mode: 'local', duty: 'site', enabled: true },
    { mode: 'wireless', duty: 'head', installationId, audience: installationId },
    { mode: 'wireless', duty: 'head', installationId, audience: installationId, gateway: 'typo' },
    { mode: 'wireless', duty: 'site', installationId, gateway: 'direct' },
    { mode: 'headless', duty: 'site', gateway: 'direct' }])
    expect(function invalidPlacement(): void { validateConfig({ ...defaults, overwatch }); }).toThrow();
});

test('direct head admission trusts only its canonical origin and never creates operator identity', async function directAdmission(): Promise<void> {
  try {
    const access = createDirectOverwatchAccess('https://head.example');
    expect(await access(new Request('https://head.example/api/auth/session', { headers: {
      'cf-access-jwt-assertion': 'forged', 'x-dovetail-origin-secret': 'forged', 'x-operator-ref': 'a'.repeat(64),
    } }))).toBeNull();
    await expect(access(new Request('https://preview.vercel.app/api/auth/session'))).rejects.toThrow();
    expect(function insecure(): void { createDirectOverwatchAccess('http://head.example'); }).toThrow();
    expect(function pathOrigin(): void { createDirectOverwatchAccess('https://head.example/path'); }).toThrow();
    for (const gateway of [undefined, 'direct'])
      await expect(createServer({ DATABASE_URL: 'fixture-inert', APP_ORIGIN: 'https://head.example', DOVETAIL_OVERWATCH_MODE: 'wireless',
        DOVETAIL_RUNTIME_DUTY: 'head', DOVETAIL_INSTALLATION_ID: installationId, DOVETAIL_MANAGEMENT_AUDIENCE: installationId,
        ...(gateway ? { DOVETAIL_OVERWATCH_GATEWAY: gateway } : {}), CLOUDFLARE_ACCESS_ISSUER: 'https://fixture.cloudflareaccess.com' })).rejects.toThrow();
  } catch (error) { throw error; }
});

test('wireless fails closed on provider privileges before serving and closes the pool', async function storageBoundary(): Promise<void> {
  try {
    let closed = 0, audited = false;
    // Only startup reads/close are exercised by this deliberately partial adapter.
    const database = { close: async function close(): Promise<void> { closed++; }, execute: async function execute(query: string): Promise<object[]> {
      try {
        if (query === catalogPrivilegesSql) { audited = true; return [{ identity: 'public.accounts', role: 'service_role', privilege_type: 'SELECT', source: 'direct' }]; }
        if (query.includes('SELECT overwatch_runtime_duty()')) return [{ duty: 'site' }];
        if (query.includes('FROM overwatch_policy')) return [{ ...policy, mode: 'wireless', managementAudience: installationId, headRole: 'dovetail_head', gatewayProfile: 'cloudflare' }];
        return [];
      } catch (error) { throw error; }
    } } as unknown as DatabaseAdapter;
    await expect(createServer({ DATABASE_URL: 'postgresql://fixture@localhost/test', APP_ORIGIN: 'https://site.example',
      DOVETAIL_OVERWATCH_MODE: 'wireless', DOVETAIL_RUNTIME_DUTY: 'site', DOVETAIL_INSTALLATION_ID: installationId },
      { dependencies: { database: function fixtureDatabase(): DatabaseAdapter { return database; } } })).rejects.toThrow('Forbidden database privileges');
    expect(audited).toBe(true); expect(closed).toBe(1);
  } catch (error) { throw error; }
});

test('wireless profile mismatch cannot downgrade owner policy or leak an opened pool', async function gatewayMismatch(): Promise<void> {
  try {
    const originSecret = Buffer.alloc(32, 8).toString('base64url');
    for (const gatewayProfile of ['direct', 'cloudflare'] as const) {
      let closed = 0, discovered = false;
      const configuredGateway = gatewayProfile === 'direct' ? 'cloudflare' : 'direct';
      const database = { close: async function close(): Promise<void> { closed++; }, execute: async function execute(query: string): Promise<object[]> {
        try {
          if (query.includes('SELECT overwatch_runtime_duty()')) return [{ duty: 'head' }];
          return [{ ...policy, mode: 'wireless', managementAudience: installationId, headRole: 'dovetail_head', gatewayProfile }];
        } catch (error) { throw error; }
      } } as unknown as DatabaseAdapter;
      await expect(createServer({ DATABASE_URL: 'fixture-inert', APP_ORIGIN: 'https://head.example',
        DOVETAIL_OVERWATCH_MODE: 'wireless', DOVETAIL_RUNTIME_DUTY: 'head', DOVETAIL_INSTALLATION_ID: installationId,
        DOVETAIL_MANAGEMENT_AUDIENCE: installationId, DOVETAIL_OVERWATCH_GATEWAY: configuredGateway,
        ...(configuredGateway === 'cloudflare' ? { CLOUDFLARE_ACCESS_ISSUER: 'https://fixture.cloudflareaccess.com',
          CLOUDFLARE_ACCESS_AUDIENCE: 'a'.repeat(64), CLOUDFLARE_ORIGIN_SECRET: originSecret } : {}) },
        { dependencies: { database: function adapter(): DatabaseAdapter { return database; },
          registry: async function discover(): Promise<never> { discovered = true; throw new Error('Profile mismatch must precede module discovery'); } } })).rejects.toThrow();
      expect(closed).toBe(1); expect(discovered).toBe(false);
    }
    for (const change of [{ DOVETAIL_OVERWATCH_GATEWAY: undefined }, { CLOUDFLARE_ACCESS_ISSUER: undefined },
      { CLOUDFLARE_ACCESS_AUDIENCE: undefined }, { CLOUDFLARE_ORIGIN_SECRET: undefined }]) {
      let pools = 0;
      await expect(createServer({ DATABASE_URL: 'fixture-inert', APP_ORIGIN: 'https://head.example',
        DOVETAIL_OVERWATCH_MODE: 'wireless', DOVETAIL_RUNTIME_DUTY: 'head', DOVETAIL_INSTALLATION_ID: installationId,
        DOVETAIL_MANAGEMENT_AUDIENCE: installationId, DOVETAIL_OVERWATCH_GATEWAY: 'cloudflare',
        CLOUDFLARE_ACCESS_ISSUER: 'https://fixture.cloudflareaccess.com', CLOUDFLARE_ACCESS_AUDIENCE: 'a'.repeat(64),
        CLOUDFLARE_ORIGIN_SECRET: originSecret, ...change }, { dependencies: {
          database: function forbiddenPool(): never { pools++; throw new Error('Incomplete Cloudflare settings must not open a pool'); },
        } })).rejects.toThrow();
      expect(pools).toBe(0);
    }
  } catch (error) { throw error; }
});

test('published API artifact stays synchronized with the shared schemas', async function apiDrift(): Promise<void> {
  try { expect(await readFile(new URL('../../docs/overwatch.openapi.json', import.meta.url), 'utf8')).toBe(renderOverwatchApi()); }
  catch (error) { throw error; }
});

test('Overwatch policy rejects missing, ambiguous, unsupported and wrong-target state', function policyValidation(): void {
  expect(validateOverwatchPolicy([policy], installationId)).toEqual(policy);
  for (const input of [undefined, [], [policy, policy], [{ ...policy, mode: 'headless' }],
    [{ ...policy, authorityEpoch: '0' }], [{ ...policy, authorityEpoch: 1 }],
    [{ ...policy, managementAudience: 'remote' }], [{ ...policy, installationId: 'invalid' }],
    [{ ...policy, gatewayProfile: 'direct' }], [{ ...policy, mode: 'wireless', headRole: 'dovetail_head', managementAudience: installationId }],
    [{ ...policy, suppliedRole: 'IT' }]])
    expect(function invalidPolicy(): void { validateOverwatchPolicy(input); }).toThrow('installation policy');
  expect(function differentTarget(): void { validateOverwatchPolicy([policy], '0e6861a1-9e81-48e9-ad7f-fbfa5fffc334'); }).toThrow('identity differs');
});
