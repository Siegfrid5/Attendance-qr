// Fixed event classification and audit transactions shared by accounts and sessions.
import type { DovetailConfig, Role } from '../lib/validate.ts';
import type { Database, DatabaseTransaction, SqlExecutor } from '../lib/db.ts';
import type { HookDispatchOptions } from './hooks.ts';
import { validateConfig, resolveLimits } from '../lib/validate.ts';
import { InputValidationError } from '../errors/index.ts';
import { dispatchHooks } from './hooks.ts';
const mandatoryKinds = new Set(['it_action', 'authentication', 'account_mutation', 'post_mutation', 'module_mutation', 'maintenance']);
const limitableKinds = new Set(['guest_visit', 'permission_denial', 'read', 'password_failure', 'session_failure', 'application_error']);
export function classifyEvent(kind: string, actorRole?: Role | null): LogClass {
  if (!mandatoryKinds.has(kind) && !limitableKinds.has(kind)) throw new InputValidationError('Unknown audit event kind');
  return actorRole === 'IT' || mandatoryKinds.has(kind) ? 'mandatory' : 'limitable';
}
export function createLogger({ database, config, random = Math.random, report, admit, operatorRef }: LoggerOptions): Logger {
  config = validateConfig(config);
  const limits = resolveLimits(config.limits);
  async function append(tx: SqlExecutor, event: LoggerEvent): Promise<StoredAuditEvent | null> {
    const allowed = ['kind', 'actorRole', 'actorUid', 'action', 'module', 'targetUid', 'outcome', 'sessionId', 'ip', 'operatorRef'];
    if (!event || Object.keys(event).some(key => !allowed.includes(key)) ||
        typeof event.action !== 'string' || !/^[a-z][a-z0-9:_-]{0,95}$/.test(event.action) ||
        !['success', 'denied', 'error'].includes(event.outcome)) throw new InputValidationError('Invalid structured audit event');
    if (event.operatorRef != null && event.operatorRef !== operatorRef) throw new InputValidationError('Audit operator differs from verified request');
    for (const field of ['actorUid', 'module', 'targetUid', 'sessionId', 'ip'] as const)
      if (event[field] != null && (typeof event[field] !== 'string' || event[field].length > 256 || /[\u0000-\u001f\u007f]/.test(event[field])))
        throw new InputValidationError('Invalid audit identifier');
    const eventClass = classifyEvent(event.kind, event.actorRole);
    if (eventClass === 'limitable') {
      const policy = limits.logging[event.kind as LimitableKind];
      if (!policy.enabled || policy.sampling === 0 || (policy.sampling < 1 && random() >= policy.sampling)) return null;
    }
    if(eventClass==='limitable'&&admit&&!await admit(tx,event))return null;
    const [row] = await tx.execute<StoredAuditEvent>(
      'INSERT INTO logs(actor_uid,action,module,target_uid,outcome,session_id,ip,event_class,event_kind,operator_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id::text AS id,actor_uid AS "actorUid",action,module,target_uid AS "targetUid",outcome,session_id AS "sessionId",ip,timestamp::text AS timestamp,event_class AS "eventClass",event_kind AS kind',
      [event.actorUid ?? null,event.action,event.module ?? null,event.targetUid ?? null,event.outcome,event.sessionId ?? null,event.ip ?? null,eventClass,event.actorRole === 'IT' ? 'it_action' : event.kind,operatorRef ?? null]);
    return Object.freeze(row);
  }
  return {
    append,
    async transaction<T>(operation: (tx: LoggerTransaction) => Promise<T>): Promise<T> {
      const events: StoredAuditEvent[] = [];
      const result = await database.transaction(tx => operation({
        ...tx,
        async audit(event: LoggerEvent) { const row = await append(tx, event); if (row) events.push(row); return row; },
      }));
      await dispatchHooks(events, config.logging, { report });
      return result;
    },
    record(event) { return this.transaction(tx => tx.audit(event)); },
  };
}

export type MandatoryKind = 'it_action' | 'authentication' | 'account_mutation' | 'post_mutation' | 'module_mutation' | 'maintenance';
export type LimitableKind = 'guest_visit' | 'permission_denial' | 'read' | 'password_failure' | 'session_failure' | 'application_error';
export type LogKind = MandatoryKind | LimitableKind;
export type LogClass = 'mandatory' | 'limitable';
export interface AuditContext { sessionId?: string | null; ip?: string | null; operatorRef?: string | null; }
export interface LoggerEvent extends AuditContext {
  kind: LogKind; actorRole?: Role | null; actorUid?: string | null; action: string;
  module?: string | null; targetUid?: string | null; outcome: 'success' | 'denied' | 'error';
}
export interface StoredAuditEvent {
  id: string; actorUid: string | null; action: string; module: string | null; targetUid: string | null;
  outcome: LoggerEvent['outcome']; sessionId: string | null; ip: string | null;
  timestamp: string; eventClass: LogClass; kind: LogKind;
}
export interface LoggerTransaction extends DatabaseTransaction { audit(event: LoggerEvent): Promise<StoredAuditEvent | null>; }
export interface Logger {
  append(tx: SqlExecutor, event: LoggerEvent): Promise<StoredAuditEvent | null>;
  transaction<T>(operation: (tx: LoggerTransaction) => Promise<T>): Promise<T>;
  record(event: LoggerEvent): Promise<StoredAuditEvent | null>;
}
export interface LoggerOptions extends HookDispatchOptions { database: Database; config: DovetailConfig; operatorRef?: string | null; random?: () => number; admit?:(tx:SqlExecutor,event:LoggerEvent)=>Promise<boolean>; }
