// Account operations enforce fresh policy, atomic allocation, audit and revocation.
import type { Database, SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig, Role, CreateAccountInput } from '../lib/validate.ts';
import type { Logger, LoggerTransaction, AuditContext } from '../logging/logger.ts';
import type { AccountRow, PublicAccount } from './account.model.ts';
import type { Action } from '../rbac/reason-codes.ts';
import { createLogger } from '../logging/logger.ts';
import { validateConfig } from '../lib/validate.ts';
import { hashPassword } from '../lib/password.ts';
import { accountInput, validateAccountState, publicAccount } from './account.model.ts';
import { authorize } from '../rbac/guards.ts';
import { createUidGenerator } from '../uid/generator.ts';
import { readSession } from '../session/stores/database.ts';
import { assertItAuthority } from '../auth/it-authority.ts';
import { AuthorizationError, AccountConflictError, AccountSlotError, AccountNotFoundError, InputValidationError } from '../errors/index.ts';

const columns = 'uid, username, password_hash AS "passwordHash", role, subset, status, created_at AS "createdAt", created_by AS "createdBy", last_login_at AS "lastLoginAt", failed_attempts AS "failedAttempts", locked_until AS "lockedUntil"';
const actions = { create: 'created', view: 'viewed', update: 'updated', delete: 'deleted' };
function databaseCause(error: unknown, code: string) {
  for (let cause = error as SqlFailure | undefined; cause; cause = cause.cause) if (cause.code === code) return cause;
}
export function createAccountService({ database, config, now = () => new Date(), logger, feedingStaff = false }: AccountServiceOptions): AccountService {
  config = validateConfig(config);
  logger ??= createLogger({ database, config });
  const load = async (tx: SqlExecutor, uid: string) => (await tx.execute<AccountRow>('SELECT ' + columns + ' FROM accounts WHERE uid = $1', [uid]))[0];
  async function audit(tx: LoggerTransaction, actorUid: string | null, action: Action, targetUid: string | null, outcome: 'success' | 'denied', context: AuditContext, actorRole?: Role) {
    if (actorRole === undefined && actorUid) actorRole = (await load(tx, actorUid))?.role;
    return tx.audit({ kind: outcome === 'denied' ? 'permission_denial' : action === 'view' ? 'read' : 'account_mutation',
      actorRole, actorUid: actorUid ?? null, action: actions[action], module: 'accounts', targetUid: targetUid ?? null,
      outcome, sessionId: context.sessionId ?? null, ip: context.ip ?? null });
  }
  async function run<T>(actorUid: string, action: Action, targetUid: string | null, context: AuditContext, operation: (tx: LoggerTransaction, actor: AccountRow, target: AccountRow) => Promise<T>, mutation = false): Promise<T> {
    if (typeof actorUid !== 'string' || !actorUid) throw new InputValidationError('Actor UID is required');
    if (targetUid != null && (typeof targetUid !== 'string' || !targetUid)) throw new InputValidationError('Target UID is required');
    try {
      return await logger!.transaction(async tx => {
        // ponytail: one lock serializes account writes; use ordered per-account locks if management throughput demands it.
        if (mutation) await tx.execute("SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('dovetail account mutations'))");
        if (context.sessionId != null) {
          const session = await readSession(tx, context.sessionId);
          if (!session?.valid || session.actorUid !== actorUid || session.accountUid !== actorUid) throw new AuthorizationError('DENY_INACTIVE_ACTOR');
        }
        const actor = await load(tx, actorUid);
        if (actor?.role === 'IT') await assertItAuthority(tx, actorUid, context.sessionId, context.operatorRef);
        const target = targetUid == null ? undefined : await load(tx, targetUid);
        authorize({ actor, action, module:'accounts', resource:target ? {...target,kind:'account'} : undefined }, config);
        if (targetUid != null && !target) throw new AccountNotFoundError('Account not found');
        if (feedingStaff && target && action !== 'view' && target.role !== 'member') throw new AuthorizationError('DENY_HIERARCHY');
        return operation(tx, actor!, target!);
      });
    } catch (error) {
      if (error instanceof AuthorizationError)
        await logger!.transaction(tx => audit(tx, actorUid, action, targetUid, 'denied', context));
      const conflict = databaseCause(error, '23505');
      if (conflict && ['accounts_username_lower_unique','accounts_username_unique'].includes((conflict.constraint_name ?? conflict.constraint)!))
        throw new AccountConflictError('Username is already in use');
      throw error;
    }
  }
  async function usernameAvailable(tx: SqlExecutor, username: string, uid = '') {
    if ((await tx.execute('SELECT uid FROM accounts WHERE lower(username) = lower($1) AND uid <> $2', [username,uid])).length)
      throw new AccountConflictError('Username is already in use, including deleted accounts');
  }
  async function slotsAvailable(tx: SqlExecutor, proposed: Pick<CreateAccountInput, 'role' | 'status'>, target?: AccountRow) {
    if (config.roles.adminSlots == null || proposed.role !== 'admin' || proposed.status === 'deleted') return;
    const [{ count }] = await tx.execute<{ count: number }>("SELECT count(*)::integer AS count FROM accounts WHERE role='admin' AND status <> 'deleted' AND uid <> $1", [target?.uid ?? '']);
    if (count >= config.roles.adminSlots) throw new AccountSlotError('Admin slot limit reached');
  }
  return {
    create(actorUid, input, context = {}) {
      return run(actorUid, 'create', null, context, async (tx, actor) => {
        const value = accountInput(input, config);
        validateAccountState(value, config);
        if (feedingStaff && (value.role !== 'admin' && value.role !== 'member' || value.status !== 'active'))
          throw new AuthorizationError('DENY_HIERARCHY');
        authorize({ actor, action:'create', module:'accounts', proposed:value }, config);
        await usernameAvailable(tx, value.username);
        await slotsAvailable(tx, value);
        const passwordHash = await hashPassword(value.password, config.roles.password);
        const uid = await createUidGenerator({counter:tx,config:config.uid,now}).account(value.role);
        const [row] = await tx.execute<AccountRow>('INSERT INTO accounts(uid,username,password_hash,role,subset,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ' + columns,
          [uid,value.username,passwordHash,value.role,value.subset,value.status,actor.uid]);
        await audit(tx, actor.uid, 'create', uid, 'success', context);
        return publicAccount(row);
      }, true);
    },
    get(actorUid, uid, context = {}) {
      if (typeof uid !== 'string' || !uid) throw new InputValidationError('Target UID is required');
      return run(actorUid, 'view', uid, context, async (tx, actor, target) => {
        if (actor.role === 'IT') await audit(tx, actor.uid, 'view', uid, 'success', context);
        return publicAccount(target);
      });
    },
    list(actorUid, {includeDeleted = false} = {}, context = {}) {
      return run(actorUid, 'view', null, context, async (tx, actor) => {
        if (typeof includeDeleted !== 'boolean') throw new InputValidationError('includeDeleted must be boolean');
        const rows = await tx.execute<AccountRow>('SELECT ' + columns + " FROM accounts WHERE ($1 OR status <> 'deleted') AND ($2 OR role <> 'IT') ORDER BY created_at,uid", [includeDeleted,actor.role==='IT']);
        if (actor.role === 'IT') await audit(tx, actor.uid, 'view', null, 'success', context);
        return rows.map(publicAccount);
      });
    },
    update(actorUid, uid, input, context = {}) { return change(actorUid, uid, input, context, 'update'); },
    delete(actorUid, uid, context = {}) { return change(actorUid, uid, {status:'deleted'}, context, 'delete'); },
  };
  function change(actorUid: string, uid: string, input: unknown, context: AuditContext, action: 'update' | 'delete') {
    return run(actorUid, action, uid, context, async (tx, actor, target) => {
      const { expected, ...value } = accountInput(input, config, true);
      const proposed = { ...target, ...value };
      validateAccountState(proposed, config);
      if (feedingStaff && (proposed.role !== 'member' || proposed.status === 'deleted')) throw new AuthorizationError('DENY_HIERARCHY');
      authorize({ actor, action, module:'accounts', resource:{...target,kind:'account'}, proposed }, config);
      if (expected && (['role', 'subset', 'status'] as const).some(key => expected[key] !== target[key]))
        throw new AccountConflictError('Account permissions or status changed; reload before saving');
      await usernameAvailable(tx, proposed.username, uid);
      await slotsAvailable(tx, proposed, target);
      const passwordHash = value.password === undefined ? target.passwordHash : await hashPassword(value.password, config.roles.password);
      const [row] = await tx.execute<AccountRow>('UPDATE accounts SET username=$2,password_hash=$3,role=$4,subset=$5,status=$6 WHERE uid=$1 RETURNING ' + columns,
        [uid,proposed.username,passwordHash,proposed.role,proposed.subset,proposed.status]);
      if (value.password !== undefined || (['role','subset','status'] as const).some(key => proposed[key] !== target[key]))
        await tx.execute('UPDATE sessions SET revoked_at=now() WHERE account_uid=$1 AND revoked_at IS NULL', [uid]);
      if (feedingStaff && (value.password !== undefined || proposed.status !== 'active')) {
        await tx.execute('DELETE FROM feeding_remembered WHERE actor_uid=$1', [uid]);
        if (proposed.status !== 'active') await tx.execute('UPDATE feeding_officers SET active=false WHERE officer_uid=$1 AND active', [uid]);
      }
      await audit(tx, actor.uid, action, uid, 'success', context);
      return publicAccount(row);
    }, true);
  }
}

interface SqlFailure { cause?: SqlFailure; code?: string; constraint_name?: string; constraint?: string; }
export interface AccountServiceOptions { database: Database; config: DovetailConfig; now?: () => Date; logger?: Logger; feedingStaff?: boolean; }
export interface AccountService {
  create(actorUid: string, input: unknown, context?: AuditContext): Promise<PublicAccount>;
  get(actorUid: string, uid: string, context?: AuditContext): Promise<PublicAccount>;
  list(actorUid: string, options?: { includeDeleted?: boolean }, context?: AuditContext): Promise<PublicAccount[]>;
  update(actorUid: string, uid: string, input: unknown, context?: AuditContext): Promise<PublicAccount>;
  delete(actorUid: string, uid: string, context?: AuditContext): Promise<PublicAccount>;
}
