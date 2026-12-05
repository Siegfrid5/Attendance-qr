// Host-only rehearsal contracts. Private materials and provider activation are deliberately separate.
import { createHash } from 'node:crypto';
import type { Database } from '../core/lib/db.ts';
import type { StorageAdapter } from '../adapters/storage/storage.interface.ts';
import type { PreviewAccount } from './preview-acceptance.ts';
import type { RecoveryOperation } from './it-recovery.ts';
import { recoverIt } from './it-recovery.ts';
import { credentialBinding, credentialGeneration } from '../core/auth/it-credentials.ts';
import { cleanupStorage } from '../core/storage/uploads.ts';
import defaults from '../dovetail.config.ts';
import { ConfigurationError } from '../core/errors/index.ts';
export type RehearsalOperation = Extract<RecoveryOperation, 'rotate' | 'transfer'>;
export interface PrivatePreview {
    environment: Record<string, string>;
    accounts: PreviewAccount[];
}
export interface RehearsalCheck {
    name: string;
    status: 'passed' | 'failed';
    at: string;
    durationMs: number;
}
export interface Preservation {
    uid: string;
    createdAt: string;
    createdBy: string | null;
    counters: string;
    marker: string;
}
export interface RehearsalPhase {
    operation: RehearsalOperation;
    from: string;
    to: string;
    state: 'prepared' | 'cutover-pending' | 'awaiting-redeployment' | 'verified' | 'failed';
    beforeAudit: string;
    baselineSessions?: Record<'bun'|'node',string>;
    auditId?: string;
    baseline?: Preservation;
    oldDeployments: Record<'bun' | 'node', string>;
    newDeployments: Partial<Record<'bun' | 'node', string>>;
    checks: RehearsalCheck[];
}
export interface RehearsalReceipt {
    version: 1;
    fixture: string;
    project: string;
    schema: string;
    ownerOid: number;
    schemaOid: number;
    scope: string;
    projects: Record<'bun' | 'node', {
        name: string;
        id: string;
        origin: string;
    }>;
    registeredFiles: string[];
    markerText: string;
    markerUid?: string;
    markerPurged?: boolean;
    phases: Partial<Record<RehearsalOperation, RehearsalPhase>>;
    createdAt: string;
    fingerprint: string;
}
export interface RecoveryState {
    uid: string;
    username: string;
    generation: string;
    binding: string | null;
    auditId: string;
    action: string | null;
    step: string | null;
    failures: number;
    hash: string;
    createdAt: string;
    createdBy: string | null;
}
export interface FileCleanupResult {
    apply: boolean;
    eligible: boolean;
    eligibleAfter: string | null;
    beforeBytes: string;
    afterBytes: string;
    ids: string[];
    absent: boolean | null;
    complete: boolean | null;
    result: {
        processed: number;
        deleted: number;
        failures: string[];
    } | null;
}
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function requireCondition(value: unknown, message: string): asserts value { if (!value)
    throw new ConfigurationError(message); }
export function itAccount(value: PrivatePreview) { const accounts = value.accounts.filter(a => a.role === 'IT'); requireCondition(accounts.length === 1 && accounts[0].uid, 'Private record requires exactly one registered IT UID'); return accounts[0]; }
export function privateCredentials(value: PrivatePreview) { return { loginSecret: value.environment.IT_LOGIN_SECRET, totpSecret: value.environment.IT_TOTP_SECRET, loginPath: value.environment.IT_LOGIN_PATH, generation: credentialGeneration(value.environment.IT_CREDENTIAL_GENERATION) }; }
export function validatePreparation(operation: RehearsalOperation, generation: string, prior?: RehearsalPhase) {
    requireCondition(operation === 'rotate' || operation === 'transfer', 'Operation must be rotate or transfer');
    requireCondition(generation === (operation === 'rotate' ? '1' : '2'), 'Rehearsal requires the expected generation; never reset or decrease it');
    if (operation === 'transfer')
        requireCondition(prior?.state === 'verified', 'Verify rotation on both deployments before preparing handover');
}
export async function readRecoveryState(database: Database): Promise<RecoveryState> {
    const rows = await database.execute<RecoveryState>(`SELECT uid,username,it_credential_generation::text AS generation,it_credential_binding AS binding,last_totp_step::text AS step,failed_attempts AS failures,password_hash AS hash,created_at::text AS "createdAt",created_by AS "createdBy",COALESCE((SELECT max(id)::text FROM logs WHERE target_uid=accounts.uid AND action IN ('it_reset','it_rotate','it_transfer')),'0') AS "auditId",(SELECT action FROM logs WHERE target_uid=accounts.uid AND action IN ('it_reset','it_rotate','it_transfer') ORDER BY id DESC LIMIT 1) AS action FROM accounts WHERE role='IT'`);
    requireCondition(rows.length === 1, 'Rehearsal requires exactly one IT seat');
    return rows[0];
}
export async function reconcileRecovery(database: Database, phase: RehearsalPhase, current: PrivatePreview, next: PrivatePreview): Promise<'not-applied' | 'applied'> {
    const row = await readRecoveryState(database), previous = itAccount(current), replacement = itAccount(next);
    requireCondition(row.uid === previous.uid && row.uid === replacement.uid, 'IT identity differs from the registered material');
    if (row.generation === phase.from) {
        requireCondition(row.username === previous.username && row.binding === await credentialBinding(privateCredentials(current)), 'Current IT binding or username differs; inspect before proceeding');
        requireCondition(row.auditId === phase.beforeAudit, 'Recovery state changed; prepare a new reviewed phase');
        return 'not-applied';
    }
    requireCondition(row.generation === phase.to && row.binding === await credentialBinding(privateCredentials(next)) && row.username === replacement.username && row.action === 'it_' + phase.operation && BigInt(row.auditId) > BigInt(phase.beforeAudit), 'Unexpected generation, binding or recovery audit; no cutover repeated');
    phase.auditId = row.auditId;
    return 'applied';
}
export async function performRecovery(database: Database, phase: RehearsalPhase, current: PrivatePreview, next: PrivatePreview) {
    if (await reconcileRecovery(database, phase, current, next) === 'applied')
        return { reconciled: true };
    const before = await readRecoveryState(database);
    const input = { operation: phase.operation, uid: before.uid, expectedGeneration: phase.from, currentCredentials: privateCredentials(current), replacementCredentials: privateCredentials(next), ...(phase.operation === 'transfer' ? { username: itAccount(next).username, password: itAccount(next).password } : {}) };
    const preview = await recoverIt(database, defaults, input);
    requireCondition(preview.uid === before.uid && preview.generation === phase.from && preview.nextGeneration === phase.to && preview.rotatesMfa === (phase.operation === 'transfer'), 'Fresh recovery preview differs from prepared intent');
    try {
        await recoverIt(database, defaults, { ...input, apply: true, confirmation: preview.confirmation });
    }
    catch (failure) {
        if (await reconcileRecovery(database, phase, current, next) !== 'applied')
            throw failure;
    }
    requireCondition(await reconcileRecovery(database, phase, current, next) === 'applied', 'Recovery commit was not confirmed');
    const after = await readRecoveryState(database);
    requireCondition(after.createdAt === before.createdAt && after.createdBy === before.createdBy && (phase.operation !== 'rotate' || after.hash === before.hash && after.step === before.step) && (phase.operation !== 'transfer' || after.step === null), 'Recovery changed protected provenance/password/replay state unexpectedly');
    return { reconciled: false };
}
export async function preservation(database: Database, markerUid: string): Promise<Preservation> {
    const row = await readRecoveryState(database);
    const posts = await database.execute('SELECT * FROM posts WHERE uid=$1', [markerUid]);
    const versions = await database.execute('SELECT * FROM versions WHERE post_uid=$1 ORDER BY id', [markerUid]);
    requireCondition(posts.length === 1 && versions.length === 1, 'Preservation marker or history differs');
    return { uid: row.uid, createdAt: row.createdAt, createdBy: row.createdBy, counters: fingerprint(await database.execute('SELECT name,value::text FROM uid_counter ORDER BY name')), marker: fingerprint({ posts, versions }) };
}
export async function checkPreservation(database: Database, markerUid: string, expected: Preservation) { requireCondition(fingerprint(await preservation(database, markerUid)) === fingerprint(expected), 'UID, provenance, counters, post or history changed during cutover'); }
export async function cleanupRegisteredFiles(database: Database, storage: StorageAdapter, ids: string[], apply = false): Promise<FileCleanupResult> {
    requireCondition(ids.length === 3 && new Set(ids).size === 3 && ids.every(id => /^[a-f0-9-]{36}$/.test(id)), 'Exactly three registered upload IDs are required');
    type FileRow = {
        id: string;
        state: string;
        charged: string;
        staging: string | null;
        final: string;
        eligibleAfter: string;
        expired: boolean;
        referenced: boolean;
    };
    const query = `SELECT s.id,s.state,s.charged_bytes::text AS charged,s.staging_key AS staging,s.final_key AS final,s.capability_expires_at::text AS "eligibleAfter",s.capability_expires_at<clock_timestamp() AS expired,EXISTS(SELECT 1 FROM posts WHERE storage_key=s.final_key UNION ALL SELECT 1 FROM versions WHERE storage_key=s.final_key) AS referenced FROM storage_objects s ORDER BY s.id`;
    const before = await database.execute<FileRow>(query);
    requireCondition(before.length === ids.length && before.every(row => ids.includes(row.id) && !row.referenced && ['delete_pending', 'deleted'].includes(row.state) && row.charged !== null), 'Unexpected upload inventory, references or lifecycle state; no deletion performed');
    const eligible = before.every(row => row.state === 'deleted' || row.expired), sum = (rows: FileRow[]) => rows.reduce((n, row) => n + BigInt(row.charged), 0n).toString();
    const eligibleAfter = before.filter(row => row.state !== 'deleted').map(row => row.eligibleAfter).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
    let result: FileCleanupResult['result'] = null;
    if (apply && eligible)
        result = await cleanupStorage({ database, storage, config: defaults, batch: ids.length });
    const after = await database.execute<FileRow>(query);
    let absent: boolean | null = null;
    if (apply && eligible) {
        absent = true;
        for (const row of after)
            for (const key of [row.staging, row.final])
                if (key) {
                    try {
                        if (await storage.inspect(key) !== null)
                            absent = false;
                    }
                    catch {
                        absent = false;
                    }
                }
    }
    return { apply, eligible, eligibleAfter, beforeBytes: sum(before), afterBytes: sum(after), ids, absent, complete: apply && eligible ? result?.failures.length === 0 && after.every(row => row.state === 'deleted' && row.charged === '0') && absent === true : null, result };
}
export async function loginBudget(database: Database, required: number) {
    // Conservatively include every 15-minute admission row: scope/IP values are intentionally opaque.
    requireCondition(Number.isInteger(required) && required > 0 && required <= 5, 'Login group must fit the existing five-attempt window');
    const [row] = await database.execute<{
        hits: number;
        resumeAt: string;
    }>(`WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())/900)::bigint*900 AS start) SELECT COALESCE(max(w.hits),0)::integer AS hits,to_timestamp(i.start+900)::text AS "resumeAt" FROM instant i LEFT JOIN rate_windows w ON w.window_seconds=900 AND w.window_start=i.start GROUP BY i.start`);
    return { allowed: row.hits + required <= 5, resumeAt: row.resumeAt, required };
}
