// Host-only IT operations: owner SQL outranks application policy. No route imports this module.
import type { Database, SqlExecutor } from '../core/lib/db.ts';
import type { DovetailConfig } from '../core/lib/validate.ts';
import type { ItCredentials } from '../core/auth/login.ts';
import { validateConfig, validateAccountInput } from '../core/lib/validate.ts';
import { credentialBinding, credentialGeneration } from '../core/auth/it-credentials.ts';
import { validateItCredentials } from '../core/auth/login.ts';
import { hashPassword, validatePassword, verifyPassword } from '../core/auth/password.ts';
import { createLogger } from '../core/logging/logger.ts';
import { ACCOUNT_LOCK } from '../core/session/session-manager.ts';
import { ConfigurationError, InputValidationError } from '../core/errors/index.ts';
import { assertOwnerReady } from './owner-context.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import defaults from '../dovetail.config.ts';
export type RecoveryOperation = 'reset' | 'rotate' | 'transfer';
export interface RecoveryOptions {
    operation: RecoveryOperation;
    uid: string;
    expectedGeneration: string;
    apply?: boolean;
    confirmation?: string;
    username?: string;
    password?: string;
    currentCredentials?: ItCredentials;
    replacementCredentials?: ItCredentials;
}
export interface RecoveryPreview {
    apply: boolean;
    operation: RecoveryOperation;
    uid: string;
    username: string;
    generation: string;
    nextGeneration: string;
    rotatesMfa: boolean;
    confirmation: string;
}
interface Seat {
    uid: string;
    username: string;
    hash: string;
    generation: string;
    binding: string | null;
    step: string | null;
    failures: number;
    locked: string | null;
    lastRecovery: string | null;
}
const digest = async (value: unknown) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))), b => b.toString(16).padStart(2, '0')).join('');
async function seat(tx: SqlExecutor): Promise<Seat> {
    const rows = await tx.execute<Seat>("SELECT uid,username,password_hash AS hash,it_credential_generation::text AS generation,it_credential_binding AS binding,last_totp_step::text AS step,failed_attempts AS failures,locked_until::text AS locked,(SELECT max(id)::text FROM logs WHERE target_uid=accounts.uid AND action IN ('it_reset','it_rotate','it_transfer')) AS \"lastRecovery\" FROM accounts WHERE role='IT' FOR UPDATE");
    if (rows.length !== 1)
        throw new ConfigurationError('Recovery requires exactly one existing IT seat');
    return rows[0];
}
export async function recoverIt(database: Database, configuration: DovetailConfig, input: RecoveryOptions): Promise<RecoveryPreview> {
    const config = validateConfig(configuration);
    if (!['reset', 'rotate', 'transfer'].includes(input.operation) || !input.uid)
        throw new InputValidationError('Recovery operation and target IT UID required');
    const generation = credentialGeneration(input.expectedGeneration);
    if (input.username !== undefined)
        validateAccountInput({ username: input.username, password: input.password ?? 'unused-policy-check', role: 'IT' });
    if (input.password !== undefined)
        validatePassword(input.password, config.roles.password);
    if (input.operation === 'transfer' && (!input.username || !input.password || !input.replacementCredentials))
        throw new InputValidationError('Transfer requires replacement username, password, login secret and TOTP seed');
    if (input.operation === 'rotate' && (!input.currentCredentials || !input.replacementCredentials))
        throw new InputValidationError('Rotation requires current and replacement private credential material');
    if (input.currentCredentials)
        validateItCredentials(input.currentCredentials);
    if (input.replacementCredentials)
        validateItCredentials(input.replacementCredentials);
    if (input.operation === 'reset' && input.replacementCredentials)
        throw new InputValidationError('Use rotation to change IT secret or MFA');
    if (input.operation === 'rotate' && (input.password !== undefined || input.username !== undefined))
        throw new InputValidationError('Use reset or transfer to replace account credentials');
    if (input.operation === 'reset' && input.username !== undefined)
        throw new InputValidationError('Use transfer to replace the IT username');
    const rotate = input.operation !== 'reset', nextGeneration = rotate ? credentialGeneration(String(BigInt(generation) + 1n)) : generation;
    const next = input.replacementCredentials ? { ...input.replacementCredentials, generation: nextGeneration } : undefined, nextBinding = next ? await credentialBinding(next) : null;
    if (input.operation === 'rotate' && input.currentCredentials!.loginSecret === next!.loginSecret)
        throw new InputValidationError('Replacement IT login secret must differ');
    const changedSeed = input.operation === 'transfer' || input.operation === 'rotate' && input.currentCredentials!.totpSecret !== next!.totpSecret;
    const inspect = async (tx: SqlExecutor) => {
        await assertOwnerReady(tx);
        const row = await seat(tx);
        if (row.uid !== input.uid || row.generation !== generation)
            throw new ConfigurationError('IT target or credential generation changed; preview again');
        if (rotate && row.binding !== null && row.binding === nextBinding)
            throw new InputValidationError('Replacement credentials must differ');
        if (input.currentCredentials && (credentialGeneration(input.currentCredentials.generation) !== generation || row.binding !== null && await credentialBinding(input.currentCredentials) !== row.binding))
            throw new ConfigurationError('Current private credential material does not match the IT seat');
        return row;
    };
    const before = await database.transaction(async (tx) => { await tx.execute(ACCOUNT_LOCK); return inspect(tx); });
    // Confirmation identifies observed state and public intent, never a password-derived verifier.
    const confirmation = await digest(['dovetail:owner-recovery:v1', before, input.operation, input.username ?? null, nextBinding, !!input.password]);
    const result: RecoveryPreview = { apply: !!input.apply, operation: input.operation, uid: before.uid, username: input.username?.trim() ?? before.username, generation, nextGeneration, rotatesMfa: !!changedSeed, confirmation };
    if (!input.apply)
        return result;
    if (input.confirmation !== confirmation)
        throw new ConfigurationError('Missing or stale recovery confirmation; preview again');
    if (input.operation === 'transfer') {
        if (next!.loginSecret === input.currentCredentials?.loginSecret || next!.totpSecret === input.currentCredentials?.totpSecret)
            throw new InputValidationError('Transfer requires a new login secret and TOTP seed');
        if (await verifyPassword(input.password, before.hash, config.roles.password))
            throw new InputValidationError('Transfer requires a different password');
    }
    const hash = input.password === undefined ? before.hash : await hashPassword(input.password, config.roles.password);
    return createLogger({ database, config }).transaction(async (tx) => {
        await tx.execute(ACCOUNT_LOCK);
        const fresh = await inspect(tx);
        if (await digest(['dovetail:owner-recovery:v1', fresh, input.operation, input.username ?? null, nextBinding, !!input.password]) !== confirmation)
            throw new ConfigurationError('IT state changed while preparing recovery; preview again');
        await tx.execute('UPDATE accounts SET username=$2,password_hash=$3,failed_attempts=0,locked_until=NULL,it_credential_generation=$4,it_credential_binding=$5,last_totp_step=CASE WHEN $6 THEN NULL ELSE last_totp_step END WHERE uid=$1', [fresh.uid, result.username, hash, nextGeneration, rotate ? nextBinding : fresh.binding, !!changedSeed]);
        await tx.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE account_uid=$1 AND revoked_at IS NULL', [fresh.uid]);
        await tx.audit({ kind: 'maintenance', actorRole: 'IT', actorUid: fresh.uid, targetUid: fresh.uid, module: 'accounts', action: 'it_' + input.operation, outcome: 'success' });
        return result;
    });
}
export async function recoveryFromEnvironment(operation: RecoveryOperation, env: Record<string, string | undefined> = process.env, args = process.argv.slice(2)) {
    if (args.some(a => a !== '--apply' && !/^--(?:uid|generation|confirm)=.+$/.test(a)))
        throw new ConfigurationError('Usage: owner-command --uid=IT_UID --generation=N [--apply --confirm=PREVIEW]');
    const get = (key: string) => args.find(a => a.startsWith('--' + key + '='))?.slice(key.length + 3);
    if (!env.DATABASE_URL_DIRECT)
        throw new ConfigurationError('DATABASE_URL_DIRECT is required for IT owner recovery');
    const current = env.IT_LOGIN_SECRET && env.IT_TOTP_SECRET ? { loginSecret: env.IT_LOGIN_SECRET, totpSecret: env.IT_TOTP_SECRET, loginPath: env.IT_LOGIN_PATH ?? '', generation: env.IT_CREDENTIAL_GENERATION } : undefined;
    const replacement = operation === 'reset' ? undefined : { loginSecret: env.IT_NEXT_LOGIN_SECRET ?? '', totpSecret: env.IT_NEXT_TOTP_SECRET ?? (operation === 'rotate' ? current?.totpSecret ?? '' : ''), loginPath: env.IT_LOGIN_PATH ?? '' };
    const database = createPostgresAdapter({ url: env.DATABASE_URL_DIRECT, schema: env.DOVETAIL_DATABASE_SCHEMA ?? 'public' });
    try {
        return await recoverIt(database, defaults, { operation, uid: get('uid') ?? '', expectedGeneration: get('generation') ?? '', confirmation: get('confirm'), apply: args.includes('--apply'), username: env.IT_NEXT_USERNAME, password: env.IT_NEXT_PASSWORD, currentCredentials: current, replacementCredentials: replacement });
    }
    finally {
        await database.close();
    }
}
