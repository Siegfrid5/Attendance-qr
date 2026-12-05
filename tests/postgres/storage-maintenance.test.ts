// Exercise the real host CLI without contacting a storage provider.
import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { applyMigrations } from '../../scripts/migrate.ts';
import { withPostgresSchema } from '../helpers/postgres.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';

const url = process.env.TEST_DATABASE_URL;
const CLI_TIMEOUT_MS = 10000;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw new Error('CI REQUIRES TEST_DATABASE_URL: storage maintenance cannot skip real Postgres');
if (!url)
    console.warn('*** STORAGE MAINTENANCE REAL POSTGRES SKIPPED: TEST_DATABASE_URL is unset. ***');

function storageMaintenanceSchemaIsolation(): Promise<void> {
    if (!url)
        throw new Error('TEST_DATABASE_URL is required');
    return withPostgresSchema(url, 'dovetail_storage_cli_', function selectedFixture(selected, schema): Promise<void> {
        return withPostgresSchema(url, 'dovetail_storage_guard_', async function guardedFixture(guarded): Promise<void> {
            try {
                const legacyId = crypto.randomUUID(), pendingId = crypto.randomUUID();
                const selectedCharge = 17, guardedCharge = 29, reviewedBytes = 64;
                for (const [database, charge] of [[selected, selectedCharge], [guarded, guardedCharge]] as const) {
                    await applyMigrations(database);
                    await database.execute("INSERT INTO storage_objects(id,actor_uid,module,intent,data_type,visibility,final_key,state,stage_present,capability_expires_at) VALUES ($1,'fixture-owner','news','legacy','image','owner',$2,'unreconciled',0,now())", [legacyId, 'files/' + legacyId]);
                    await database.execute("INSERT INTO storage_objects(id,actor_uid,module,intent,data_type,visibility,final_key,state,charged_bytes,capability_expires_at) VALUES ($1,'fixture-owner','news','create','image','owner',$2,'pending',$3,now())", [pendingId, 'files/' + pendingId, charge]);
                }
                const selectedObjects = await selected.execute('SELECT * FROM storage_objects ORDER BY id');
                const guardedObjects = await guarded.execute('SELECT * FROM storage_objects ORDER BY id');
                const guardedLogs = await guarded.execute('SELECT * FROM logs ORDER BY id');
                const [{ role }] = await selected.execute<{ role: string }>('SELECT current_user AS role');
                const ownerUrl = new URL(url);
                // The fixture owner is NOLOGIN; the test administrator retains SET authority.
                ownerUrl.searchParams.set('options', '-c role=' + role);
                const env = { ...process.env };
                for (const key of Object.keys(env))
                    if (/DATABASE|PASSWORD|TOKEN|SECRET|^CI$/i.test(key))
                        delete env[key];
                env.DATABASE_URL_DIRECT = ownerUrl.href;
                env.DOVETAIL_DATABASE_SCHEMA = schema;

                function runStorageCommand(args: readonly string[]): unknown {
                    const result = spawnSync(process.execPath, ['--no-env-file', 'scripts/storage-maintenance.ts', ...args], { env, encoding: 'utf8', timeout: CLI_TIMEOUT_MS });
                    if (result.error)
                        throw result.error;
                    expect(result.status).toBe(0);
                    expect(result.stderr).toBe('');
                    const output: unknown = JSON.parse(result.stdout);
                    return output;
                }

                const expectedReport = { chargedBytes: String(selectedCharge), unreconciled: '1', pending: '1', failed: '0' };
                expect(runStorageCommand(['report'])).toEqual(expectedReport);
                expect(runStorageCommand(['cleanup'])).toEqual(expectedReport);
                expect(await selected.execute('SELECT * FROM storage_objects ORDER BY id')).toEqual(selectedObjects);
                expect(await selected.execute('SELECT * FROM logs')).toEqual([]);

                expect(runStorageCommand(['reconcile', legacyId, String(reviewedBytes), 'image/png', '0'.repeat(64), '--apply'])).toEqual({ reconciled: legacyId });
                expect(await selected.execute('SELECT state,charged_bytes::text,actual_bytes::text,mime_type,sha256 FROM storage_objects WHERE id=$1', [legacyId])).toEqual([{ state: 'attached', charged_bytes: String(reviewedBytes), actual_bytes: String(reviewedBytes), mime_type: 'image/png', sha256: '0'.repeat(64) }]);
                expect(await selected.execute('SELECT action,target_uid,outcome,event_class,event_kind FROM logs ORDER BY id')).toEqual([{ action: 'storage_reconciled', target_uid: legacyId, outcome: 'success', event_class: 'mandatory', event_kind: 'maintenance' }]);
                expect(runStorageCommand(['report'])).toEqual({ ...expectedReport, chargedBytes: String(selectedCharge + reviewedBytes), unreconciled: '0' });
                expect(await guarded.execute('SELECT * FROM storage_objects ORDER BY id')).toEqual(guardedObjects);
                expect(await guarded.execute('SELECT * FROM logs ORDER BY id')).toEqual(guardedLogs);
            }
            catch (error) {
                throw error;
            }
        });
    });
}

(url ? test : test.skip)('real storage CLI: configured schema isolates reports, reconciliation and audits', storageMaintenanceSchemaIsolation, postgresTestTimeout);
