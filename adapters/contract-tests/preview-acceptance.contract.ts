// Persistent-fixture contract: real owner authority, restricted unique runtime and guarded removal.
import { expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DatabaseAdapter, DatabaseTransaction } from '../../core/lib/db.ts';
import { previewPlan, asPreviewOwner, installPreviewSchema } from '../../scripts/preview-acceptance.ts';
import { ReceiptJournal, ownerIdentity, endpointIdentity, cleanupFixtures, assertRoleControl } from '../../scripts/database-admin.ts';
import { assertInventory, assertPrivateSchema } from '../../scripts/database-privileges.ts';
import { dovetailObjects } from '../../scripts/migrate.ts';
async function rejected(operation: Promise<unknown>, message?: string) {
    let failure: unknown;
    try {
        await operation;
    }
    catch (error) {
        failure = error;
    }
    expect(failure).toBeDefined();
    if (message) {
        let item = failure as {
            message?: string;
            cause?: unknown;
        } | undefined;
        let found = false;
        for (let i = 0; item && i < 8; i++, item = item.cause as typeof item)
            if (item.message?.includes(message))
                found = true;
        expect(found).toBe(true);
    }
}
export async function runPreviewFixtureContract(admin: DatabaseAdapter, fail = false) {
    const plan = previewPlan('abcdefghijklmnopqrst'), directory = mkdtempSync(join(tmpdir(), 'dovetail-preview-'));
    const url = 'postgres://localhost/preview_fixture', identity = await ownerIdentity(admin), journal = new ReceiptJournal(join(directory, 'database.json'), { ...identity, endpoint: endpointIdentity(url) });
    const base = asPreviewOwner(admin, plan.owner, plan.schema);
    const owner = fail ? { ...base, transaction: <T>(callback: (tx: DatabaseTransaction) => Promise<T>) => base.transaction(tx => callback({ ...tx, execute: async (query, parameters) => {
                if (query.startsWith('CREATE TABLE IF NOT EXISTS _dovetail_migrations'))
                    throw Error('injected migration interruption');
                return tx.execute(query, parameters);
            } })) } : base;
    try {
        if (fail) {
            await rejected(installPreviewSchema(admin, owner, plan, journal, randomBytes(32).toString('base64url')), 'injected migration interruption');
            expect(journal.receipt.roles).toHaveLength(2);
            expect(journal.receipt.schemas).toHaveLength(1);
        }
        else {
            await installPreviewSchema(admin, owner, plan, journal, randomBytes(32).toString('base64url'));
            await assertInventory(owner, plan.schema, dovetailObjects);
            await assertPrivateSchema(owner, plan.schema);
            for (const role of [plan.owner, plan.runtime])
                expect(await assertRoleControl(admin, role, identity.administrator)).toEqual({ canCreate: true, admin: true, canSet: true, inherits: false });
            const external = plan.schema + '_external';
            await admin.execute('CREATE SCHEMA "' + external + '"');
            try {
                await admin.execute('CREATE TABLE "' + external + '".outside(id integer)');
                await admin.execute('CREATE POLICY outside ON "' + external + '".outside TO "' + plan.runtime + '" USING (true)');
                await rejected(cleanupFixtures(admin, journal.receipt, url), 'Unexpected external role dependency');
            }
            finally {
                await admin.execute('DROP TABLE IF EXISTS "' + external + '".outside');
                await admin.execute('DROP SCHEMA "' + external + '"');
            }
            const runtime = asPreviewOwner(admin, plan.runtime, plan.schema);
            await runtime.execute("INSERT INTO modules(id,name,route,config) VALUES ('preview','Preview','/preview','{}')");
            expect((await runtime.execute('SELECT id FROM modules'))[0].id).toBe('preview');
            await rejected(runtime.execute('CREATE TABLE forbidden(id integer)'));
            await rejected(runtime.execute('TRUNCATE accounts'));
            await rejected(runtime.execute('SELECT * FROM _dovetail_migrations'));
            expect((await runtime.execute('SELECT * FROM accounts')).length).toBe(0);
            const [{ count }] = await owner.execute<{
                count: number;
            }>('SELECT count(*)::integer AS count FROM pg_policies WHERE schemaname=$1 AND roles=ARRAY[$2]::name[]', [plan.schema, plan.runtime]);
            expect(count).toBe(10);
            expect(await runtime.execute('SELECT mode FROM overwatch_policy')).toEqual([{ mode: 'local' }]);
            await rejected(runtime.execute('DELETE FROM overwatch_policy'));
        }
        expect((await cleanupFixtures(admin, journal.receipt, url)).roles).toHaveLength(2);
    }
    finally {
        try {
            await cleanupFixtures(admin, journal.receipt, url, true);
        }
        finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }
    expect(await admin.execute('SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])', [[plan.owner, plan.runtime]])).toEqual([]);
    expect(await admin.execute('SELECT 1 FROM pg_namespace WHERE nspname=$1', [plan.schema])).toEqual([]);
}
