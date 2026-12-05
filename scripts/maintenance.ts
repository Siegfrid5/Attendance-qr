// Explicit host maintenance only. Web handlers must never import owner credentials.
import type { Database, SqlExecutor } from '../core/lib/db.ts';
import type { DovetailConfig } from '../core/lib/validate.ts';
import type { LimitableKind } from '../core/logging/logger.ts';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import defaults from '../dovetail.config.ts';
import { validateConfig, resolveLimits } from '../core/lib/validate.ts';
import { ConfigurationError, InputValidationError } from '../core/errors/index.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
export const limitableKinds: LimitableKind[] = ['guest_visit','permission_denial','read','password_failure','session_failure','application_error'];

async function maintenanceEvent(tx: SqlExecutor, action: string, actorUid: string | null) {
  if (actorUid != null && (typeof actorUid !== 'string' || !actorUid || actorUid.length > 256 || /[\u0000-\u001f\u007f]/.test(actorUid))) throw new InputValidationError('Invalid maintenance actor identifier');
  await tx.execute("INSERT INTO logs(actor_uid,action,outcome,event_class,event_kind) VALUES ($1,$2,'success','mandatory','maintenance')",[actorUid ?? null,action]);
}

function bounded(value: number, maximum: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new InputValidationError('Invalid maintenance batch size');
  return value;
}

async function cutoff(tx: SqlExecutor, days: number) {
  return (await  (tx.execute("SELECT clock_timestamp()-($1::integer * interval '1 day') AS cutoff",[days]) as Promise<Array<{"cutoff": Date | string}>>))[0].cutoff;
}

export async function cleanupSessions(database: Database, {config=defaults,apply=false,batchSize,actorUid=null}: MaintenanceOptions={}): Promise<SessionCleanupResult> {
  const limits=resolveLimits(validateConfig(config).limits), batch=bounded(batchSize ?? limits.sessions.cleanupBatch,1000);
  return database.transaction(async tx=>{
    const [{count}]=await  (tx.execute("SELECT count(*)::text AS count FROM sessions WHERE revoked_at IS NOT NULL OR idle_expires_at <= clock_timestamp() OR absolute_expires_at <= clock_timestamp()") as Promise<Array<{"count": string}>>);
    if(!apply)return {eligible:count,deleted:0,batchSize:batch};
    const rows=await  (tx.execute(`DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE revoked_at IS NOT NULL OR idle_expires_at <= clock_timestamp() OR absolute_expires_at <= clock_timestamp()
      ORDER BY LEAST(idle_expires_at,absolute_expires_at),id LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING id`,[batch]) as Promise<Array<{"id": string}>>);
    if(rows.length)await maintenanceEvent(tx,'cleanup_sessions:'+rows.length,actorUid);
    return {eligible:count,deleted:rows.length,batchSize:batch};
  });
}


export async function cleanupRateWindows(database: Database,{apply=false,batchSize=100,actorUid=null}: MaintenanceOptions={}): Promise<SessionCleanupResult> {
 const batch=bounded(batchSize,1000);
 return database.transaction(async tx=>{
  const [{count}]=await tx.execute<{count:string}>('SELECT count(*)::text AS count FROM rate_windows WHERE expires_at<clock_timestamp()');
  if(!apply)return {eligible:count,deleted:0,batchSize:batch};
  const rows=await tx.execute('DELETE FROM rate_windows WHERE ctid IN (SELECT ctid FROM rate_windows WHERE expires_at<clock_timestamp() ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING key_hash',[batch]);
  if(rows.length)await maintenanceEvent(tx,'cleanup_rate_windows:'+rows.length,actorUid);
  return {eligible:count,deleted:rows.length,batchSize:batch};
 });
}

export async function retainLogs(database: Database,{config=defaults,kind,apply=false,batchSize,actorUid=null}: RetentionOptions={}): Promise<LogRetentionResult> {
  const limits=resolveLimits(validateConfig(config).limits), policy=limits.logging[ (kind as LimitableKind)];
  if(!limitableKinds.includes( (kind as LimitableKind)))throw new InputValidationError('Retention only accepts limitable event kinds');
  const maintenance=limits.logging.maintenance,batch=bounded(batchSize ?? maintenance.batchSize,500);
  if(policy.retentionDays==null)return {kind,eligible:'0',deleted:0,indefinite:true};
  return database.transaction(async tx=>{
    // SET LOCAL is safe through a transaction pooler; owner maintenance still requires the direct URL.
    await tx.execute("SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)",
      [maintenance.lockTimeoutMs+'ms',maintenance.statementTimeoutMs+'ms']);
    const before=await cutoff(tx, (policy.retentionDays as number));
    const [{count}]=await  (tx.execute("SELECT count(*)::text AS count FROM logs WHERE event_class='limitable' AND event_kind=$1 AND timestamp < $2",[kind,before]) as Promise<Array<{"count": string}>>);
    if(!apply || count==='0')return {kind,eligible:count,deleted:0};
    await tx.execute('ALTER TABLE logs DISABLE TRIGGER logs_append_only');
    const rows=await  (tx.execute(`DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE event_class='limitable' AND event_kind=$1 AND timestamp < $2 ORDER BY timestamp,id LIMIT $3) RETURNING id`,[kind,before,batch]) as Promise<Array<{"id": string}>>);
    await tx.execute('ALTER TABLE logs ENABLE TRIGGER logs_append_only');
    if(rows.length)await maintenanceEvent(tx,'retention:'+kind+':'+rows.length,actorUid);
    return {kind,eligible:count,deleted:rows.length};
  });
}

export async function databaseBudget(database: Database,{config=defaults}: BudgetOptions={}): Promise<DatabaseBudgetResult> {
  const limits=resolveLimits(validateConfig(config).limits);
  return database.transaction(async tx=>{
    const [{databaseBytes}]=await  (tx.execute('SELECT pg_database_size(current_database())::text AS "databaseBytes"') as Promise<Array<{"databaseBytes": string}>>);
    const tables=await  (tx.execute(`SELECT c.relname AS name,pg_table_size(c.oid)::text AS "tableBytes",pg_indexes_size(c.oid)::text AS "indexBytes",pg_total_relation_size(c.oid)::text AS "totalBytes"
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relkind='r'
      AND c.relname IN ('accounts','posts','versions','modules','sessions','logs','uid_counter','storage_objects','rate_windows') ORDER BY c.relname`) as Promise<Array<{"name": string; "tableBytes": string; "indexBytes": string; "totalBytes": string}>>);
    const candidates: PruneCandidate[]=[];
    for(const kind of limitableKinds){
      const days=limits.logging[ (kind as LimitableKind)].retentionDays;
      const rows=days==null?[]:await  (tx.execute(`SELECT count(*)::text AS count,COALESCE(sum(pg_column_size(l)),0)::text AS bytes FROM logs l
        WHERE event_class='limitable' AND event_kind=$1 AND timestamp < clock_timestamp()-($2::integer * interval '1 day')`,[kind,days]) as Promise<Array<{"count": string; "bytes": string}>>);
      candidates.push({priority:1,type:'limitable_logs',kind,count:rows[0]?.count ?? '0',estimatedRowBytes:rows[0]?.bytes ?? '0'});
    }
    const [expired]=await  (tx.execute(`SELECT count(*)::text AS count,COALESCE(sum(pg_column_size(s)),0)::text AS bytes FROM sessions s
      WHERE revoked_at IS NOT NULL OR idle_expires_at <= clock_timestamp() OR absolute_expires_at <= clock_timestamp()`) as Promise<Array<{"count": string; "bytes": string}>>);
    candidates.push({priority:2,type:'expired_sessions',count:expired.count,estimatedRowBytes:expired.bytes});
    const depth=limits.versions.historyDepth;
    const [old]=depth==null?[{count:'0',bytes:'0'}]:await  (tx.execute(`SELECT count(*)::text AS count,COALESCE(sum(bytes),0)::text AS bytes FROM
      (SELECT row_number() OVER (PARTITION BY post_uid ORDER BY created_at DESC,id DESC) AS position,pg_column_size(v) AS bytes FROM versions v) ranked WHERE position > $1`,[depth]) as Promise<Array<{"count": string; "bytes": string}>>);
    candidates.push({priority:3,type:'old_versions',count:old.count,estimatedRowBytes:old.bytes});
    const cap=limits.database.softCapBytes;
    return {databaseBytes,softCapBytes:cap,overBudget:cap!=null&&BigInt(databaseBytes)>BigInt(cap),
      utilization:cap==null?null:Number(databaseBytes)/cap,tables,candidates};
  });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,...args]=process.argv.slice(2);
  if(!['budget','sessions','logs','rates'].includes(command)||args.some(arg=>!/^--(?:apply$|kind=.+$|batch=[0-9]+$|actor=.+$)/.test(arg)))
    throw new ConfigurationError('Usage: bun run maintenance budget|sessions|logs|rates [--kind=guest_visit] [--batch=100] [--apply --actor=operator-id]');

  const get=(name: string)=>args.find(arg=>arg.startsWith('--'+name+'='))?.split('=').slice(1).join('=');
  const options={apply:args.includes('--apply'),kind:get('kind'),actorUid:get('actor'),batchSize:get('batch')==null?undefined:Number(get('batch'))};
  if(options.apply&&!options.actorUid)throw new ConfigurationError('--actor is required for explicit maintenance writes');
  if(!process.env.DATABASE_URL_DIRECT)throw new ConfigurationError('DATABASE_URL_DIRECT is required for host maintenance');
  const db=createPostgresAdapter({url:process.env.DATABASE_URL_DIRECT,schema:process.env.DOVETAIL_DATABASE_SCHEMA??'public'});
  try{console.log(JSON.stringify(await (command==='budget'?databaseBudget(db):command==='sessions'?cleanupSessions(db,options):command==='rates'?cleanupRateWindows(db,options):retainLogs(db,options)),null,2));}
  finally{await db.close();}
}

export interface BudgetOptions { config?: DovetailConfig; }
export interface MaintenanceOptions extends BudgetOptions { apply?: boolean; batchSize?: number; actorUid?: string | null; }
export interface RetentionOptions extends MaintenanceOptions { kind?: string; }
export interface SessionCleanupResult { eligible: string; deleted: number; batchSize: number; }
export interface LogRetentionResult { kind: string | undefined; eligible: string; deleted: number; indefinite?: boolean; }
export interface TableSize { name: string; tableBytes: string; indexBytes: string; totalBytes: string; }
interface CandidateSize { count: string; estimatedRowBytes: string; }
export type PruneCandidate = CandidateSize & (
  { priority: 1; type: 'limitable_logs'; kind: LimitableKind } |
  { priority: 2; type: 'expired_sessions'; kind?: never } |
  { priority: 3; type: 'old_versions'; kind?: never }
);
export interface DatabaseBudgetResult {
  databaseBytes: string; softCapBytes: number | null; overBudget: boolean;
  utilization: number | null; tables: TableSize[]; candidates: PruneCandidate[];
}
