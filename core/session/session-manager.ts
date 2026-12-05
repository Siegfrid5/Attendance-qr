// Fresh reads avoid row-lock writes; due touches alone lock account before session.
import type { Database, SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig, Role, AccountStatus } from '../lib/validate.ts';
import type { Logger, LoggerTransaction, AuditContext, LogKind } from '../logging/logger.ts';
import type { SessionRow } from './stores/database.ts';
import { validateConfig, resolveLimits } from '../lib/validate.ts';
import { createLogger } from '../logging/logger.ts';
import { createUidGenerator } from '../uid/generator.ts';
import { SessionError, GuestCapacityError, InputValidationError } from '../errors/index.ts';
import { readSession } from './stores/database.ts';
import { newSessionToken, sessionDigest, sha256 } from './tokens.ts';
import { assertItAuthority } from '../auth/it-authority.ts';
import { readOverwatchPolicy } from '../auth/overwatch-policy.ts';
export const ACCOUNT_LOCK = "SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('dovetail account mutations'))";
export const rememberedPasswordBinding = (hash: string): Promise<string> => sha256('dovetail:remembered:v1:' + hash);
const sessionColumns = 'id,actor_uid AS "actorUid",account_uid AS "accountUid",role,installation_id AS "installationId",audience,authority_epoch::text AS "authorityEpoch",operator_ref AS "operatorRef",created_at AS "createdAt",last_seen_at AS "lastSeenAt",idle_expires_at AS "idleExpiresAt",absolute_expires_at AS "absoluteExpiresAt",revoked_at AS "revokedAt"';
export function createSessionManager({ database, config, logger, now, admitGuest }: SessionManagerOptions): SessionManager {
  config = validateConfig(config);
  const limits = resolveLimits(config.limits);
  logger ??= createLogger({ database, config });
  const suppliedNow = () => now ? new Date(now()).toISOString() : null;
  const instant = async (tx: SqlExecutor) => new Date((await tx.execute<{ now: Date | string }>('SELECT COALESCE($1::timestamptz,clock_timestamp()) AS now',[suppliedNow()]))[0].now);
  const read = (tx: SqlExecutor, id: string) => readSession(tx, id, suppliedNow());
  function operatorMatchesProfile(operatorRef: string | null | undefined): boolean {
    if (config.overwatch.gateway === 'direct') return operatorRef == null;
    return config.overwatch.gateway === 'cloudflare' && /^[a-f0-9]{64}$/.test(operatorRef ?? '');
  }
  async function headMatchesPolicy(tx: SqlExecutor): Promise<boolean> {
    try {
      const policy = await readOverwatchPolicy(tx, config.overwatch.installationId);
      return policy.mode === 'wireless' && policy.managementAudience === config.overwatch.audience && policy.gatewayProfile === config.overwatch.gateway;
    } catch (error) { throw error; }
  }
  const view = (row: SessionViewRow): ValidatedSession => ({
    kind: 'session',
    actor: row.accountUid ? {uid:row.uid!,username:row.username!,role:row.accountRole!,subset:row.subset!,status:row.status!} :
      {uid:row.actorUid,role:'view-only',subset:null,status:'active'},
    session: Object.fromEntries(['id','actorUid','accountUid','role','installationId','audience','authorityEpoch','operatorRef','createdAt','lastSeenAt','idleExpiresAt','absoluteExpiresAt','revokedAt']
      .map(key=>[key,row[key as keyof SessionMetadata]])) as unknown as SessionMetadata,
  });
  const audit = (tx: LoggerTransaction, kind: LogKind, action: string, row?: AuditRow, outcome: 'success' | 'denied' = 'success', context: AuditContext = {}) => tx.audit({
    kind, action, actorUid: row?.actorUid ?? row?.uid ?? null, actorRole: row?.accountRole ?? (row?.accountUid ? row.role : undefined),
    module: 'sessions', targetUid: row?.actorUid ?? row?.uid ?? null, outcome, sessionId: row?.id ?? null, ip: context.ip ?? null,
  });
  async function fail(row: SessionRow | undefined, context: AuditContext): Promise<never> {
    const role = row?.accountRole;
    if (role === 'IT' || limits.logging.session_failure.enabled)
      await logger!.record({ kind:'session_failure', actorRole:role,actorUid:row?.actorUid ?? null,
        action:'session_invalid',module:'sessions',targetUid:row?.accountUid ?? null,outcome:'denied',sessionId:row?.id ?? null,ip:context.ip ?? null });
    throw new SessionError('Invalid or expired session');
  }
  async function insert(tx: SqlExecutor, actor: { uid: string; role: Role; accountUid?: string }, token: string, at: Date, operatorRef?: string | null) {
    const id = await sessionDigest(token), expiry = config.session.expiry[actor.role];
    const [row] = await tx.execute<SessionMetadata>(
      'INSERT INTO sessions(id,actor_uid,account_uid,role,created_at,last_seen_at,idle_expires_at,absolute_expires_at,operator_ref) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8) RETURNING '+sessionColumns,
      [id,actor.uid,actor.accountUid ?? null,actor.role,at.toISOString(),new Date(at.getTime()+expiry.idleSeconds*1000).toISOString(),new Date(at.getTime()+expiry.absoluteSeconds*1000).toISOString(),operatorRef ?? null]);
    return row;
  }
  type IssuanceActor = { uid: string; username: string; hash: string; role: Role; subset: string | null; status: AccountStatus };
  async function issueInTransaction(tx:LoggerTransaction,{accountUid,channel='normal',replaceToken,context={}}:Omit<AuthenticatedIssuance,'verifiedPasswordHash'>,
    verified: (actor: IssuanceActor) => boolean | Promise<boolean>):Promise<IssuedSession>{
          await tx.execute(ACCOUNT_LOCK);
          const actor = (await tx.execute<IssuanceActor>('SELECT uid,username,password_hash AS hash,role,subset,status FROM accounts WHERE uid=$1 FOR SHARE',[accountUid]))[0];
          if (!actor || actor.status !== 'active' || !await verified(actor) ||
              (channel === 'overwatch' ? actor.role !== 'IT' : actor.role === 'IT')) throw new SessionError('Authenticated account state changed or channel is forbidden');
          if (actor.role === 'IT') await assertItAuthority(tx, actor.uid);
          if (config.overwatch.duty === 'head' && (actor.role !== 'IT' || !operatorMatchesProfile(context.operatorRef) || !await headMatchesPolicy(tx)) ||
              actor.role === 'IT' && (config.overwatch.mode === 'headless' || config.overwatch.mode === 'wireless' && config.overwatch.duty !== 'head'))
            throw new SessionError('Session channel is unavailable on this runtime');
          if (replaceToken) {
            const prior = await sessionDigest(replaceToken);
            await tx.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL',[prior]);
          }
          const token = newSessionToken();
          const row = await insert(tx,{...actor,accountUid:actor.uid},token,await instant(tx),context.operatorRef);
          await audit(tx,'authentication','session_issued',{...row,accountRole:actor.role},'success',context);
          return {...view({...row,uid:actor.uid,username:actor.username,accountRole:actor.role,subset:actor.subset,status:actor.status}),token};
  }
  return {
    issueAuthenticatedInTransaction(tx, options) { return issueInTransaction(tx, options, actor => actor.hash === options.verifiedPasswordHash); },
    issueRememberedInTransaction(tx, options) {
      return issueInTransaction(tx, options, async actor => (actor.role === 'admin' || actor.role === 'member') && await rememberedPasswordBinding(actor.hash) === options.passwordBinding);
    },
    async issueGuest(context = {}) {
      if (config.overwatch.duty === 'head') throw new SessionError('Private head does not issue guest sessions');
      const result = await logger.transaction(async tx => {
        if(admitGuest&&!await admitGuest(tx,context))return {kind:'anonymous' as const,actor:null,session:null};
        await tx.execute(ACCOUNT_LOCK);
        const at = await instant(tx);
        // No audit for opportunistic cleanup: a cookieless bot must not generate permanent cleanup rows.
        await tx.execute(`DELETE FROM sessions WHERE id IN (SELECT id FROM sessions
          WHERE account_uid IS NULL AND (revoked_at IS NOT NULL OR idle_expires_at <= $1 OR absolute_expires_at <= $1)
          ORDER BY LEAST(idle_expires_at,absolute_expires_at),id LIMIT $2 FOR UPDATE SKIP LOCKED)`,
          [at.toISOString(),limits.sessions.opportunisticCleanupBatch]);
        if (limits.sessions.liveGuestCap != null) {
          const [{count}] = await tx.execute<{ count: number }>(`SELECT count(*)::integer AS count FROM sessions WHERE account_uid IS NULL
            AND revoked_at IS NULL AND idle_expires_at > $1 AND absolute_expires_at > $1`,[at.toISOString()]);
          if (count >= limits.sessions.liveGuestCap) return {kind:'anonymous' as const,actor:null,session:null};
        }
        const uid = await createUidGenerator({counter:tx,config:config.uid,now:()=>at}).guest();
        const token = newSessionToken(), row = await insert(tx,{uid,role:'view-only'},token,at);
        await audit(tx,'guest_visit','guest_visit',row,'success',context);
        return {...view(row),token};
      });
      if (result.kind === 'anonymous' && limits.sessions.onGuestCapacity === 'deny') throw new GuestCapacityError('Live guest session capacity reached');
      return result;
    },
    async issueAuthenticated({ accountUid, verifiedPasswordHash, channel = 'normal', replaceToken, context = {} }) {
      if (typeof accountUid !== 'string' || typeof verifiedPasswordHash !== 'string' || !['normal','overwatch'].includes(channel))
        throw new InputValidationError('Invalid authenticated session issuance');
      try {
        return await logger.transaction(async tx => {
          return issueInTransaction(tx,{accountUid,channel,replaceToken,context}, actor => actor.hash === verifiedPasswordHash);
        });
      } catch (error) {
        if (error instanceof SessionError) {
          const actor = (await database.execute<{ uid: string; role: Role }>('SELECT uid,role FROM accounts WHERE uid=$1',[accountUid]))[0];
          if (channel === 'overwatch' || actor?.role === 'IT' || limits.logging.session_failure.enabled)
            await logger!.record({kind:channel === 'overwatch' ? 'authentication' : 'session_failure',actorRole:actor?.role,
              actorUid:null,targetUid:actor?.uid ?? null,action:'session_issuance_denied',module:'sessions',outcome:'denied',ip:context.ip ?? null});
        }
        throw error;
      }
    },
    async validate(token, context = {}) {
      let id;
      try { id = await sessionDigest(token); } catch { return fail(undefined, context); }
      let row = await read(database,id);
      if (!row?.valid) return fail(row,context);
      if (config.overwatch.duty === 'head' && (row.role !== 'IT' || row.audience !== config.overwatch.audience ||
          !operatorMatchesProfile(row.operatorRef) || row.operatorRef !== (context.operatorRef ?? null) || !await headMatchesPolicy(database)) ||
          config.overwatch.installationId && row.installationId !== config.overwatch.installationId ||
          row.role === 'IT' && (config.overwatch.mode === 'headless' || config.overwatch.mode === 'wireless' && config.overwatch.duty !== 'head'))
        return fail(row,context);
      if (new Date(row.now).getTime()-new Date(row.lastSeenAt).getTime() >= config.session.touchWindowSeconds*1000) {
        row = await database.transaction(async tx => {
          if (row!.accountUid) await tx.execute('SELECT uid FROM accounts WHERE uid=$1 FOR SHARE',[row!.accountUid]);
          await tx.execute('SELECT id FROM sessions WHERE id=$1 FOR UPDATE',[id]);
          const fresh = await read(tx,id);
          if (!fresh?.valid) return fresh;
          const at = new Date(fresh.now), expiry = config.session.expiry[fresh.role];
          // Retain elapsed idle time so renewal cannot revive a stricter module's expired authority.
          await tx.execute(`UPDATE sessions SET maximum_idle_ms=GREATEST(maximum_idle_ms,ceil(GREATEST(0,extract(epoch FROM ($2::timestamptz-last_seen_at)))*1000)::bigint),last_seen_at=$2,idle_expires_at=LEAST(absolute_expires_at,$3::timestamptz)
            WHERE id=$1 AND revoked_at IS NULL AND idle_expires_at > $2 AND absolute_expires_at > $2
            AND last_seen_at <= $4`,
            [id,at.toISOString(),new Date(at.getTime()+expiry.idleSeconds*1000).toISOString(),new Date(at.getTime()-config.session.touchWindowSeconds*1000).toISOString()]);
          return read(tx,id);
        });
        if (!row?.valid) return fail(row,context);
      }
      return view(row);
    },
    async revoke(token, context = {}) {
      const id = await sessionDigest(token);
      return logger.transaction(async tx => {
        const initial = await read(tx,id);
        if (!initial) return false;
        if (initial.accountUid) await tx.execute('SELECT uid FROM accounts WHERE uid=$1 FOR SHARE',[initial.accountUid]);
        const [row] = await tx.execute<SessionMetadata>('UPDATE sessions SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL RETURNING '+sessionColumns,[id]);
        if (!row) return false;
        if (row.accountUid) await audit(tx,'authentication','session_revoked',{...row,accountRole:initial.accountRole},'success',context);
        return true;
      });
    },
    async revokeAll(accountUid, context = {}) {
      return logger.transaction(async tx => {
        await tx.execute(ACCOUNT_LOCK);
        const actor = (await tx.execute<{ uid: string; role: Role }>('SELECT uid,role FROM accounts WHERE uid=$1 FOR SHARE',[accountUid]))[0];
        if (!actor) throw new SessionError('Account not found');
        const rows = await tx.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE account_uid=$1 AND revoked_at IS NULL RETURNING id',[accountUid]);
        await audit(tx,'authentication','sessions_revoked',{...actor,actorUid:actor.uid,accountUid:actor.uid},'success',context);
        return rows.length;
      });
    },
  };
}

export interface SessionMetadata {
  id: string; actorUid: string; accountUid: string | null; role: Role;
  installationId: string | null; audience: string | null; authorityEpoch: string | null;
  operatorRef: string | null;
  createdAt: Date | string; lastSeenAt: Date | string; idleExpiresAt: Date | string; absoluteExpiresAt: Date | string; revokedAt: Date | string | null;
}
export interface SessionActor { uid: string; username?: string; role: Role; subset: string | null; status: AccountStatus; }
export interface ValidatedSession { kind: 'session'; actor: SessionActor; session: SessionMetadata; token?: string; }
export interface IssuedSession extends ValidatedSession { token: string; }
export interface AnonymousSession { kind: 'anonymous'; actor: null; session: null; token?: never; }
export interface AuthenticatedIssuance {
  accountUid: string; verifiedPasswordHash: string; channel?: 'normal' | 'overwatch'; replaceToken?: string; context?: AuditContext;
}
export interface SessionManager {
  issueGuest(context?: AuditContext): Promise<IssuedSession | AnonymousSession>;
  issueAuthenticated(options: AuthenticatedIssuance): Promise<IssuedSession>;
  issueAuthenticatedInTransaction(tx:LoggerTransaction,options:AuthenticatedIssuance):Promise<IssuedSession>;
  issueRememberedInTransaction(tx:LoggerTransaction,options:Omit<AuthenticatedIssuance,'verifiedPasswordHash'|'channel'> & {passwordBinding:string}):Promise<IssuedSession>;
  validate(token: unknown, context?: AuditContext): Promise<ValidatedSession>;
  revoke(token: unknown, context?: AuditContext): Promise<boolean>;
  revokeAll(accountUid: string, context?: AuditContext): Promise<number>;
}
export interface SessionManagerOptions { database: Database; config: DovetailConfig; logger?: Logger; now?: () => Date; admitGuest?:(tx:SqlExecutor,context:AuditContext)=>Promise<boolean>; }
type SessionViewRow = SessionMetadata & Partial<Pick<SessionRow, 'uid' | 'username' | 'accountRole' | 'subset' | 'status'>>;
type AuditRow = Partial<SessionMetadata & Pick<SessionRow, 'uid' | 'accountRole'>>;
