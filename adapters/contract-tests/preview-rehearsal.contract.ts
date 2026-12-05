// Actual migrations and host-only operations; no Supabase/Vercel credentials are used here.
import { expect } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activateRehearsalMaterial } from '../../scripts/preview-rehearsal.ts';
import type { Database, DatabaseTransaction } from '../../core/lib/db.ts';
import { phase4Fixture, memoryStorage, png, IT, actor, text, services } from '../../tests/helpers/phase4.ts';
import { phase5Fixture, itCredentials, password } from '../../tests/helpers/phase5.ts';
import { credentialBinding } from '../../core/auth/it-credentials.ts';
import { recoverIt } from '../../scripts/it-recovery.ts';
import { cleanupRegisteredFiles, performRecovery, reconcileRecovery, readRecoveryState, preservation, checkPreservation } from '../../scripts/preview-rehearsal-state.ts';
import type { PrivatePreview, RehearsalPhase } from '../../scripts/preview-rehearsal-state.ts';
async function uploads(database: Database, future = false) { const fixture = await phase4Fixture(database), memory = memoryStorage(); const ids: string[] = [], keys: string[] = []; for (let i = 0; i < 3; i++) {
    const id = crypto.randomUUID(), staging = 'staging/' + crypto.randomUUID(), final = 'files/' + crypto.randomUUID();
    ids.push(id);
    keys.push(staging, final);
    memory.objects.set(staging, png);
    memory.objects.set(final, png);
    await database.execute("INSERT INTO storage_objects(id,actor_uid,module,intent,data_type,visibility,staging_key,final_key,state,ceiling,charged_bytes,actual_bytes,capability_expires_at) VALUES ($1,$2,'news','create','image','owner',$3,$4,'delete_pending',1024,1092,68,clock_timestamp()+$5::integer*interval '1 hour')", [id, IT, staging, final, future ? 1 : -1]);
} const posts = services(database, fixture); const marker = await posts.create(actor(IT), 'news', text('preserved')); await posts.update(actor(IT), marker.uid, marker.revision, text('history preserved')); return { ...memory, ids, keys, marker }; }
async function beforeExpiry(database: Database) { const f = await uploads(database, true), before = await database.execute('SELECT * FROM storage_objects ORDER BY id'); let calls = 0; const result = await cleanupRegisteredFiles(database, { ...f.storage, delete: async () => { calls++; } }, f.ids, true); expect(result.eligible).toBe(false); expect(result.afterBytes).toBe('3276'); expect(result.complete).toBeNull(); expect(calls).toBe(0); expect(await database.execute('SELECT * FROM storage_objects ORDER BY id')).toEqual(before); expect(await database.execute("SELECT id FROM logs WHERE action='storage_cleanup'")).toHaveLength(0); }
async function afterExpiry(database: Database) { const f = await uploads(database), before = await preservation(database, f.marker.uid); const result = await cleanupRegisteredFiles(database, f.storage, f.ids, true); expect(result).toMatchObject({ eligible: true, beforeBytes: '3276', afterBytes: '0', absent: true, complete: true, result: { processed: 3, deleted: 3, failures: [] } }); expect(f.objects.size).toBe(0); await checkPreservation(database, f.marker.uid, before); const repeat = await cleanupRegisteredFiles(database, f.storage, f.ids, true); expect(repeat).toMatchObject({ beforeBytes: '0', afterBytes: '0', complete: true, result: { processed: 0, deleted: 0, failures: [] } }); expect(await database.execute("SELECT id FROM logs WHERE action='storage_cleanup' AND event_class='mandatory'")).toHaveLength(1); }
async function failedDeletion(database: Database) { const f = await uploads(database), blocked = f.keys[1]; const result = await cleanupRegisteredFiles(database, { ...f.storage, delete: async (key) => { if (key === blocked)
        throw Error('Injected deletion failure'); await f.storage.delete(key); } }, f.ids, true); expect(result.complete).toBe(false); expect(result.absent).toBe(false); expect(result.afterBytes).toBe('1092'); expect(result.result?.failures).toEqual([f.ids[0]]); expect((await database.execute<{
    charged_bytes: string;
}>('SELECT charged_bytes::text FROM storage_objects WHERE id=$1', [f.ids[0]]))[0].charged_bytes).toBe('1092'); }
async function unregistered(database: Database) { const f = await uploads(database); expect(await cleanupRegisteredFiles(database, f.storage, [...f.ids.slice(0, 2), crypto.randomUUID()], true).catch(e => e)).toBeInstanceOf(Error); expect(f.objects.size).toBe(6); await database.execute("UPDATE posts SET storage_key=$2,data=NULL,data_type='image',mime_type='image/png' WHERE uid=$1", [f.marker.uid, f.keys[1]]); expect(await cleanupRegisteredFiles(database, f.storage, f.ids, true).catch(e => e)).toBeInstanceOf(Error); expect(f.objects.size).toBe(6); }
async function recovery(database: Database) { const f = await phase5Fixture(database); const current: PrivatePreview = { environment: { IT_LOGIN_SECRET: itCredentials.loginSecret, IT_TOTP_SECRET: itCredentials.totpSecret, IT_LOGIN_PATH: itCredentials.loginPath, IT_CREDENTIAL_GENERATION: '1' }, accounts: [{ role: 'IT', uid: IT, username: 'IT', password }] }; await database.execute('UPDATE accounts SET it_credential_binding=$2 WHERE uid=$1', [IT, await credentialBinding(itCredentials)]); const next = structuredClone(current); next.environment.IT_CREDENTIAL_GENERATION = '2'; next.environment.IT_LOGIN_SECRET = Buffer.alloc(32, 3).toString('base64url'); const state = await readRecoveryState(database); const phase: RehearsalPhase = { operation: 'rotate', from: '1', to: '2', state: 'cutover-pending', beforeAudit: state.auditId, oldDeployments: { bun: 'dpl_bun', node: 'dpl_node' }, newDeployments: {}, checks: [] }; let injected = false; const lost: Database = { ...database, transaction: <T>(callback: (tx: DatabaseTransaction) => Promise<T>) => { let mutated = false; return database.transaction(tx => callback({ ...tx, execute: async (query, parameters) => { if (query.startsWith('UPDATE accounts SET username='))
            mutated = true; return tx.execute(query, parameters); } })).then(result => { if (mutated && !injected) {
        injected = true;
        throw Error('Injected response loss after commit');
    } return result; }); } }; const directory = mkdtempSync(join(tmpdir(), 'dovetail-rehearsal-adopt-')), path = join(directory, 'private.json'); writeFileSync(path, JSON.stringify(current)); try {
    expect(await activateRehearsalMaterial(database, phase, current, next, path).catch(e => e)).toBeInstanceOf(Error);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(current);
    expect(await performRecovery(lost, phase, current, next)).toEqual({ reconciled: false });
    await activateRehearsalMaterial(database, phase, current, next, path);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(next);
    expect(current.environment.IT_CREDENTIAL_GENERATION).toBe('1');
}
finally {
    rmSync(directory, { recursive: true, force: true });
} expect(injected).toBe(true); expect(await reconcileRecovery(database, phase, current, next)).toBe('applied'); expect(await performRecovery(database, phase, current, next)).toEqual({ reconciled: true }); expect(await database.execute("SELECT id FROM logs WHERE action='it_rotate'")).toHaveLength(1); expect(phase.auditId).toBeDefined(); await database.execute('UPDATE accounts SET it_credential_generation=3 WHERE uid=$1', [IT]); expect(await reconcileRecovery(database, phase, current, next).catch(e => e)).toBeInstanceOf(Error); expect(f.config).toBeDefined(); }
async function staleRecovery(database: Database) { await phase5Fixture(database); const current: PrivatePreview = { environment: { IT_LOGIN_SECRET: itCredentials.loginSecret, IT_TOTP_SECRET: itCredentials.totpSecret, IT_LOGIN_PATH: itCredentials.loginPath, IT_CREDENTIAL_GENERATION: '1' }, accounts: [{ role: 'IT', uid: IT, username: 'IT', password }] }; await database.execute('UPDATE accounts SET it_credential_binding=$2 WHERE uid=$1', [IT, await credentialBinding(itCredentials)]); const next = structuredClone(current); next.environment.IT_CREDENTIAL_GENERATION = '2'; next.environment.IT_LOGIN_SECRET = Buffer.alloc(32, 4).toString('base64url'); const phase: RehearsalPhase = { operation: 'rotate', from: '1', to: '2', state: 'prepared', beforeAudit: (await readRecoveryState(database)).auditId, oldDeployments: { bun: 'dpl_bun', node: 'dpl_node' }, newDeployments: {}, checks: [] }; const input = { operation: 'reset' as const, uid: IT, expectedGeneration: '1' }; const preview = await recoverIt(database, defaults, input); await recoverIt(database, defaultsForTest(), { ...input, apply: true, confirmation: preview.confirmation }); expect(await reconcileRecovery(database, phase, current, next).catch(e => e)).toBeInstanceOf(Error); expect(await database.execute("SELECT id FROM logs WHERE action='it_rotate'")).toHaveLength(0); }
import defaults from '../../dovetail.config.ts';
function defaultsForTest() { return defaults; }
export const rehearsalContracts: Array<[
    string,
    (database: Database) => Promise<void>
]> = [['expiry blocks physical deletion and charge release', beforeExpiry], ['actual deletion rereads charges and preserves unrelated history', afterExpiry], ['failed deletion retains its charge and reports exact target', failedDeletion], ['unregistered or referenced objects cannot be removed', unregistered], ['lost commit response reconciles without a second rotation', recovery], ['a changed recovery audit invalidates prepared intent', staleRecovery]];
