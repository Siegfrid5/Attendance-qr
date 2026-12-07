// Pure host-tool guards; every credential below is a deliberate offline fixture.
import { test, expect } from 'bun:test';
import { validatePreparation, privateCredentials, fingerprint, loginBudget } from '../../scripts/preview-rehearsal-state.ts';
import type { RehearsalPhase, PrivatePreview } from '../../scripts/preview-rehearsal-state.ts';
import { RehearsalHttpClient, VercelInspection } from '../../scripts/preview-rehearsal-http.ts';
import { saveRehearsalJson, validatePrivatePreview, validateRehearsalReceipt } from '../../scripts/preview-rehearsal.ts';
import { previewPlan } from '../../scripts/preview-acceptance.ts';
import type { PreviewReceipt } from '../../scripts/preview-acceptance.ts';
import type { Database } from '../../core/lib/db.ts';
import { credentialBinding } from '../../core/auth/it-credentials.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('rehearsal permits only ordered generation 1→2→3 cutovers', () => { expect(() => validatePreparation('rotate', '1')).not.toThrow(); expect(() => validatePreparation('transfer', '2', { state: 'verified' } as RehearsalPhase)).not.toThrow(); for (const [op, gen] of [['rotate', '2'], ['transfer', '1'], ['transfer', '3']] as const)
    expect(() => validatePreparation(op, gen)).toThrow('expected generation'); expect(() => validatePreparation('transfer', '2', { state: 'awaiting-redeployment' } as RehearsalPhase)).toThrow('both deployments'); });
test('private generation materials bind independently and archives can retain the old generation', async () => { const base = { environment: { IT_LOGIN_SECRET: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', IT_TOTP_SECRET: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', IT_LOGIN_PATH: '/private-fixture-sign-in', IT_CREDENTIAL_GENERATION: '1' }, accounts: [] } as PrivatePreview; const next = structuredClone(base); next.environment.IT_CREDENTIAL_GENERATION = '2'; expect(privateCredentials(next).generation).toBe('2'); expect(await credentialBinding(privateCredentials(next))).not.toBe(await credentialBinding(privateCredentials(base))); expect(base.environment.IT_CREDENTIAL_GENERATION).toBe('1'); });
test('atomic rehearsal persistence preserves exact JSON and never prints its values', () => { const dir = mkdtempSync(join(tmpdir(), 'dovetail-rehearsal-')); try {
    const path = join(dir, 'private.json');
    saveRehearsalJson(path, { fixture: 'first' });
    saveRehearsalJson(path, { fixture: 'replacement' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ fixture: 'replacement' });
}
finally {
    rmSync(dir, { recursive: true, force: true });
} });
test('private fixture validation rejects altered schema, account roles and generation', () => { const plan = previewPlan('abcdefghijklmnopqrst', '1'.repeat(24)), receipt = { plan } as PreviewReceipt; const value: PrivatePreview = { environment: { DOVETAIL_DATABASE_SCHEMA: plan.schema, SUPABASE_STORAGE_BUCKET: plan.bucket, SUPABASE_URL: 'https://' + plan.project + '.supabase.co', IT_LOGIN_SECRET: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', IT_TOTP_SECRET: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', IT_LOGIN_PATH: '/private-fixture-sign-in', IT_CREDENTIAL_GENERATION: '2' }, accounts: (['IT', 'admin', 'member', 'view-only'] as const).map(role => ({ role, uid: role, username: role, password: 'offline fixture password' })) }; expect(validatePrivatePreview(value, receipt)).toBe(value); for (const changed of [({ ...value, environment: { ...value.environment, DOVETAIL_DATABASE_SCHEMA: 'public' } }), ({ ...value, accounts: value.accounts.slice(1) }), ({ ...value, environment: { ...value.environment, IT_CREDENTIAL_GENERATION: '0' } })])
    expect(() => validatePrivatePreview(changed, receipt)).toThrow(); });
test('admission inspection reserves a whole group without consuming a request', async () => { let calls = 0; const database = { execute: async () => { calls++; return [{ hits: 3, resumeAt: '2026-10-15T00:15:00Z' }]; } } as unknown as Database; expect((await loginBudget(database, 3)).allowed).toBe(false); expect((await loginBudget(database, 2)).allowed).toBe(true); expect(calls).toBe(2); expect(() => fingerprint({ a: 1 })).not.toThrow(); expect(await loginBudget(database, 0).catch(e => e)).toBeInstanceOf(Error); });
test('protected client refuses escaping paths and hides its bypass from serialization', async () => { const client = new RehearsalHttpClient('https://fixture.vercel.app', 'https://fixture-deployment.vercel.app', 'fixture-bypass-value'); for (const path of ['//foreign.invalid', '/\\foreign.invalid', 'https://foreign.invalid'])
    expect(await client.request(path).catch(e => e)).toBeInstanceOf(Error); expect(JSON.stringify(client)).not.toContain('fixture-bypass-value'); for (const origin of ['http://fixture.vercel.app', 'https://foreign.invalid', 'https://fixture.vercel.app/path'])
    expect(() => new RehearsalHttpClient(origin, origin, 'unused')).toThrow(); });
test('protected transport keeps canonical Origin while addressing a verified immutable deployment', async () => { const original = globalThis.fetch; const client = new RehearsalHttpClient('https://fixture.vercel.app', 'https://fixture-old.vercel.app', 'offline-bypass'); try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { expect(new URL(String(input)).origin).toBe('https://fixture-old.vercel.app'); const headers = new Headers(init?.headers); expect(headers.get('origin')).toBe('https://fixture.vercel.app'); expect(headers.get('x-vercel-protection-bypass')).toBe('offline-bypass'); expect(init?.redirect).toBe('error'); return Response.json({ data: {} }); }) as typeof fetch;
    expect((await client.request('/api/check', 'POST', {})).ok).toBe(true);
}
finally {
    globalThis.fetch = original;
} });
test('Vercel inspection guards project and canonical alias identities without weakening protection', () => { const api = new VercelInspection('fixture'); api.api = <T>(path: string) => (path.startsWith('/v9/') ? { id: 'prj_fixture', name: 'fixture', ssoProtection: { deploymentType: 'all' }, protectionBypass: { offline: { scope: 'automation-bypass' } } } : { id: path.endsWith('dpl_other') ? 'dpl_other' : 'dpl_active', projectId: 'prj_fixture', url: 'fixture-active.vercel.app', readyState: 'READY', target: 'production', regions: ['sin1'] }) as T; const project = { name: 'fixture', id: 'prj_fixture', origin: 'https://fixture.vercel.app' }; expect(api.inspect('bun', project).deployment.id).toBe('dpl_active');
    expect(()=>api.assertActivePair({bun:project,node:project},{bun:'dpl_active',node:'dpl_active'})).not.toThrow();
    expect(()=>api.assertActivePair({bun:project,node:project},{bun:'dpl_active',node:'dpl_other'})).toThrow('alias'); expect(() => api.inspect('bun', project, 'dpl_other')).toThrow('alias'); expect(() => api.client({ ...project, id: 'prj_other' })).toThrow('differs'); expect(() => api.deployment('https://foreign.invalid', 'prj_fixture')).toThrow('Expected'); });
test('rehearsal journal binds fixture OIDs and exact project origins', () => { const fixture = { database: { id: 'receipt-fixture', roles: [{ name: 'fixture-owner', oid: 11 }], schemas: [{ oid: 12 }] }, plan: { project: 'abcdefghijklmnopqrst', schema: 'dovetail_fixture', owner: 'fixture-owner' } } as unknown as PreviewReceipt; const project = { name: 'fixture', id: 'prj_fixture', origin: 'https://fixture.vercel.app' }; const value = { version: 1, fixture: 'receipt-fixture', project: fixture.plan.project, schema: fixture.plan.schema, ownerOid: 11, schemaOid: 12, registeredFiles: ['a', 'b', 'c'], projects: { bun: project, node: project }, phases: {} } as unknown as import('../../scripts/preview-rehearsal-state.ts').RehearsalReceipt; expect(validateRehearsalReceipt(value, fixture)).toBe(value); for (const changed of [{ ...value, ownerOid: 13 }, { ...value, schemaOid: 14 }, { ...value, registeredFiles: ['a', 'a', 'b'] }, { ...value, projects: { ...value.projects, node: { ...project, origin: 'https://foreign.invalid' } } }])
    expect(() => validateRehearsalReceipt(changed, fixture)).toThrow(); });
