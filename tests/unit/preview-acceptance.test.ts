// Pure guards for the persistent preview harness. No credentials or hosted connections.
import { test, expect } from 'bun:test';
import { previewPlan, previewConfiguration, previewRuntimeUrl, installPreviewSchema, loadPreviewReceipt } from '../../scripts/preview-acceptance.ts';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { ReceiptJournal } from '../../scripts/database-admin.ts';
import { reviewedRuntimeGrants } from '../../scripts/database-admin.ts';
import type { Database } from '../../core/lib/db.ts';
const ref = 'abcdefghijklmnopqrst';
function env() { return { SUPABASE_TEST_PROJECT_REF: ref, SUPABASE_URL: 'https://' + ref + '.supabase.co', SUPABASE_STORAGE_SECRET_KEY: 'sb_secret_fixture', DATABASE_URL_DIRECT: 'postgres://postgres:fixture@db.' + ref + '.supabase.co:5432/postgres?sslmode=require', DATABASE_URL: 'postgres://dovetail_runtime.' + ref + ':fixture@aws-0-ap-southeast-2.pooler.supabase.com:6543/postgres?sslmode=require' }; }
test('preview resources are unique, bounded and accepted by recovery naming rules', () => {
    const a = previewPlan(ref), b = previewPlan(ref);
    expect(a.schema).not.toBe(b.schema);
    for (const name of [a.owner, a.runtime, a.schema])
        expect(name).toMatch(/^dovetail_[a-z0-9_]{1,54}$/);
    expect(a.maximumBytes).toBe(10485760);
    expect(a.bucket).toMatch(/^dovetail-preview-[a-f0-9]{24}$/);
});
test('preview plan rejects arbitrary schema and bucket suffixes', () => {
    expect(() => previewPlan(ref, 'public')).toThrow('Invalid preview');
    expect(() => previewPlan('wrong')).toThrow('Invalid preview');
});
test('preview configuration binds direct, pooled and Storage identities without leaking values', () => {
    expect(previewConfiguration(env()).project).toBe(ref);
    for (const altered of [{ SUPABASE_URL: 'https://elsewhere.invalid' }, { DATABASE_URL_DIRECT: env().DATABASE_URL_DIRECT.replace('sslmode=require', 'sslmode=disable') }, { DATABASE_URL: env().DATABASE_URL.replace(':6543', ':5432') }, { SUPABASE_STORAGE_SECRET_KEY: 'eyJ_not_a_secret_key' }, { DATABASE_URL_DIRECT: 'invalid-sensitive-input' }]) {
        try {
            previewConfiguration({ ...env(), ...altered });
            throw Error('accepted');
        }
        catch (error) {
            expect((error as Error).message).toContain('Preview requires');
            expect((error as Error).message).not.toContain('fixture');
            expect((error as Error).message).not.toContain('sensitive-input');
        }
    }
});
test('isolated pooler URL preserves endpoint and TLS while replacing only role/password', () => {
    const plan = previewPlan(ref), password = 'private@:/#?';
    const url = new URL(previewRuntimeUrl(env().DATABASE_URL, plan.runtime, password));
    expect(decodeURIComponent(url.username)).toBe(plan.runtime + '.' + ref);
    expect(decodeURIComponent(url.password)).toBe(password);
    expect(url.port).toBe('6543');
    expect(url.searchParams.get('sslmode')).toBe('require');
    expect(env().DATABASE_URL).toContain('dovetail_runtime.');
});
test('reviewed runtime grants reject executable recipients before SQL', async () => {
    let calls = 0;
    await expect(reviewedRuntimeGrants({ execute: async () => { calls++; return []; } }, 'public', 'other;role')).rejects.toThrow('Invalid runtime role');
    expect(calls).toBe(0);
});
test('reviewed runtime grants target only the chosen isolated role and exact inventory', async () => {
    const calls: string[] = [];
    await reviewedRuntimeGrants({ execute: async (q) => { calls.push(q); return []; } }, 'dovetail_preview', 'dovetail_preview_run');
    expect(calls).toHaveLength(8);
    expect(calls.every(q => q.endsWith('TO "dovetail_preview_run"') || q.endsWith('FROM "dovetail_preview_run"'))).toBe(true);
    expect(calls).toContain('REVOKE ALL ON "dovetail_preview"."overwatch_policy" FROM "dovetail_preview_run"');
    expect(calls).toContain('GRANT SELECT ON "dovetail_preview"."overwatch_policy" TO "dovetail_preview_run"');
    expect(calls.some(q => q.includes('ALL TABLES'))).toBe(false);
    expect(calls.some(q => q.includes('_dovetail_migrations'))).toBe(false);
});
test('preview provisioning rejects a weak database password before any mutation', async () => {
    let calls = 0;
    const db = { execute: async () => { calls++; return []; } } as unknown as Database;
    await expect(installPreviewSchema(db, db, previewPlan(ref), {} as Parameters<typeof installPreviewSchema>[3], 'short')).rejects.toThrow('fresh random runtime password');
    expect(calls).toBe(0);
});
test('preview recovery uses the durable journal after interruption and rejects changed identities', () => {
    const root = resolve('.local/preview-acceptance');
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(join(root, 'unit-'));
    try {
        const plan = previewPlan(ref), target = { endpoint: 'localhost:5433/test', databaseName: 'test', databaseOid: 1, administrator: 'owner', administratorOid: 2, sessionUser: 'owner', serverVersion: '17.11', superuser: false, createRole: true };
        const journal = new ReceiptJournal(join(directory, 'database.json'), target);
        const outer = { version: 1, plan, database: structuredClone(journal.receipt), status: 'preparing' };
        const path = join(directory, 'receipt.json');
        writeFileSync(path, JSON.stringify(outer));
        journal.role({ name: plan.owner, oid: 3 });
        expect(loadPreviewReceipt(path).database.roles).toEqual([{ name: plan.owner, oid: 3 }]);
        writeFileSync(join(directory, 'database.json'), JSON.stringify({ ...journal.receipt, id: 'different' }));
        expect(() => loadPreviewReceipt(path)).toThrow('journal identity differs');
        journal.save();
        writeFileSync(path, JSON.stringify({ ...outer, plan: { ...plan, schema: 'public' } }));
        expect(() => loadPreviewReceipt(path)).toThrow('Invalid preview project or suffix');
    }
    finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
