// Owner-only diagnostics and recovery. No web handler imports privileged credentials.
import type {Database, DatabaseAdapter, SqlExecutor} from '../core/lib/db.ts';
import {createPostgresAdapter} from '../adapters/database/postgres.adapter.ts';
import {ConfigurationError} from '../core/errors/index.ts';
import {catalogObjectsSql, catalogPrivilegesSql, defaultPrivilegesSql} from './database-privileges.ts';
import type {CatalogObject, PrivilegeExposure, DefaultExposure} from './database-privileges.ts';
import {dovetailObjects,feedingMutableTables,feedingInsertOnlyTables} from './migrate.ts';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomBytes, pbkdf2Sync, createHmac} from 'node:crypto';

export const quoteIdentifier = (value: string): string => '"'+value.replaceAll('"','""')+'"';
export interface RoleIdentity {name: string; oid: number;}
export interface SchemaIdentity extends RoleIdentity {ownerOid: number;}
export interface OwnerIdentity {
  databaseName: string; databaseOid: number; administrator: string; administratorOid: number;
  sessionUser: string; serverVersion: string; superuser: boolean; createRole: boolean;
}
export interface ReceiptTarget extends OwnerIdentity {endpoint: string;}
export interface RecoveryReceipt {
  version: 1; id: string; target: ReceiptTarget; status: 'pending'|'complete';
  roles: RoleIdentity[]; schemas: SchemaIdentity[];
}
export interface RoleAuthority {canCreate: boolean; admin: boolean; canSet: boolean; inherits: boolean;}
export interface DiagnosticResult {
  identity: OwnerIdentity; schema: string; objects: Array<{identity: string; owner: string; controlled: boolean}>;
  providerExposure: PrivilegeExposure[]; defaults: DefaultExposure[]; guards: Array<{table: string; trigger: string; enabled: string}>;
  runtime: {exists: boolean; safe: boolean; authority: RoleAuthority|null; privileges: Record<string,boolean>|null};
}
export interface ProvisioningResult {created: boolean; role: string; authority: RoleAuthority;}
export interface CleanupResult {apply: boolean; roles: string[]; schemas: string[]; absent: string[];}
export async function ownerIdentity(database: SqlExecutor): Promise<OwnerIdentity> {
  const [identity]=await database.execute<OwnerIdentity>(`SELECT current_database() AS "databaseName",d.oid AS "databaseOid",
    current_user AS administrator,r.oid AS "administratorOid",session_user AS "sessionUser",
    current_setting('server_version') AS "serverVersion",r.rolsuper AS superuser,r.rolcreaterole AS "createRole"
    FROM pg_database d JOIN pg_roles r ON r.rolname=current_user WHERE d.datname=current_database()`);
  if(!identity)throw new ConfigurationError('Cannot identify the database administrator');
  return identity;
}
export async function roleAuthority(database: SqlExecutor,name: string,administrator: string): Promise<RoleAuthority> {
  const [row]=await database.execute<RoleAuthority>(`SELECT (a.rolcreaterole OR a.rolsuper) AS "canCreate",
    COALESCE(bool_or(m.admin_option),false) AS admin,pg_has_role(a.oid,r.oid,'SET') AS "canSet",
    COALESCE(bool_or(m.inherit_option),false) AS inherits
    FROM pg_roles r CROSS JOIN pg_roles a LEFT JOIN pg_auth_members m ON m.roleid=r.oid AND m.member=a.oid
    WHERE r.rolname=$1 AND a.rolname=$2 GROUP BY a.oid,a.rolcreaterole,a.rolsuper,r.oid`,[name,administrator]);
  if(!row)throw new ConfigurationError('Role or administrator is absent: '+name);
  return row;
}
export async function assertRoleControl(database: SqlExecutor,name: string,administrator: string): Promise<RoleAuthority> {
  const authority=await roleAuthority(database,name,administrator);
  if(!authority.canCreate||!authority.admin||!authority.canSet||authority.inherits)
    throw new ConfigurationError('Owner control missing for '+name+': require CREATEROLE, ADMIN TRUE, SET TRUE, INHERIT FALSE before provisioning commits');
  return authority;
}
export async function createControlledRole(database: Database,name: string,options: string,creator?: string,
  beforeCommit?: (role: RoleIdentity)=>void): Promise<RoleIdentity> {
  if(!/^[a-z][a-z0-9_]{0,62}$/.test(name)||!/^NOLOGIN NOSUPERUSER NOCREATEDB (?:NOCREATEROLE|CREATEROLE) (?:NOINHERIT|INHERIT) NOBYPASSRLS$/.test(options))
    throw new ConfigurationError('Invalid controlled role provisioning options');
  return database.transaction(async tx=>{
    const [{administrator}]=await tx.execute<{administrator: string}>('SELECT current_user AS administrator');
    await tx.execute('CREATE ROLE '+quoteIdentifier(name)+' '+options);
    // Preserve provider-issued ADMIN authority; adding a grant back to its grantor can form a cycle.
    const [{admin}]=await tx.execute<{admin: boolean}>('SELECT COALESCE(bool_or(m.admin_option),false) AS admin FROM pg_auth_members m WHERE m.roleid=$1::regrole AND m.member=$2::regrole',[name,administrator]);
    await tx.execute('GRANT '+quoteIdentifier(name)+' TO '+quoteIdentifier(administrator)+(admin?' WITH INHERIT FALSE, SET TRUE':' WITH ADMIN TRUE, INHERIT FALSE, SET TRUE'));
    if(creator&&creator!==administrator)await tx.execute('GRANT '+quoteIdentifier(name)+' TO '+quoteIdentifier(creator)+' WITH ADMIN TRUE, INHERIT FALSE, SET TRUE');
    await assertRoleControl(tx,name,administrator);
    const [{oid}]=await tx.execute<{oid: number}>('SELECT oid FROM pg_roles WHERE rolname=$1',[name]);
    const role={name,oid};beforeCommit?.(role);return role;
  });
}
export class ReceiptJournal {
  readonly path: string;
  readonly receipt: RecoveryReceipt;
  constructor(path: string,target: ReceiptTarget) {
    this.path=resolve(path);this.receipt={version:1,id:crypto.randomUUID(),target,status:'pending',roles:[],schemas:[]};
    this.save();
  }
  save(): void {
    mkdirSync(dirname(this.path),{recursive:true});
    const temporary=this.path+'.tmp';
    writeFileSync(temporary,JSON.stringify(this.receipt,null,2)+'\n',{mode:0o600});renameSync(temporary,this.path);
  }
  role(role: RoleIdentity): void {this.receipt.roles.push(role);this.save();}
  schema(schema: SchemaIdentity): void {this.receipt.schemas.push(schema);this.save();}
  complete(): void {this.receipt.status='complete';this.save();}
}
export function endpointIdentity(url: string): string {
  const parsed=new URL(url);return parsed.hostname+':'+(parsed.port||'5432')+parsed.pathname;
}
export async function createReceipt(database: SqlExecutor,url: string,label: string): Promise<ReceiptJournal> {
  return new ReceiptJournal(resolve('.local','database-recovery',label+'-'+crypto.randomUUID()+'.json'),{...await ownerIdentity(database),endpoint:endpointIdentity(url)});
}
export async function checkDatabase(database: Database): Promise<DiagnosticResult> {
  return database.transaction(async tx=>{
    const identity=await ownerIdentity(tx),[{schema}]=await tx.execute<{schema: string}>('SELECT current_schema() AS schema');
    const objects=await tx.execute<CatalogObject>(catalogObjectsSql,[schema]);
    const expected=new Set(Object.entries(dovetailObjects).flatMap(([kind,names])=>names.map(name=>kind+':'+(kind==='functions'||kind==='procedures'?name+'()':name))));
    const owned=objects.filter(object=>expected.has(object.kind+':'+object.name));
    const runtime=await tx.execute<{rolsuper: boolean;rolcreatedb: boolean;rolcreaterole: boolean;rolinherit: boolean;rolbypassrls: boolean}>("SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolbypassrls FROM pg_roles WHERE rolname='dovetail_runtime'");
    const guards=await tx.execute<{table: string;trigger: string;enabled: string}>(`SELECT c.relname AS table,t.tgname AS trigger,t.tgenabled::text AS enabled FROM pg_trigger t
      JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=$1::regnamespace AND NOT t.tgisinternal AND c.relname=ANY($2::text[]) ORDER BY c.relname,t.tgname`,[schema,dovetailObjects.tables]);
    let privileges: Record<string,boolean>|null=null;
    if(runtime.length&&owned.some(object=>object.name==='accounts'))[privileges]=await tx.execute<Record<string,boolean>>(`SELECT
      has_schema_privilege('dovetail_runtime',$1,'CREATE') AS schema_create,
      has_table_privilege('dovetail_runtime',$2,'TRUNCATE') AS account_truncate,
      has_table_privilege('dovetail_runtime',$3,'DELETE') AS log_delete,
      has_table_privilege('dovetail_runtime',$4,'SELECT') AS ledger_read`,[schema,schema+'.accounts',schema+'.logs',schema+'._dovetail_migrations']);
    const identities=new Set(owned.map(object=>object.identity));
    return {identity,schema,objects:owned.map(object=>({identity:object.identity,owner:object.owner===identity.administratorOid?identity.administrator:'oid:'+object.owner,controlled:object.owner===identity.administratorOid})),
      providerExposure:(await tx.execute<PrivilegeExposure>(catalogPrivilegesSql,[schema])).filter(row=>identities.has(row.identity)),
      defaults:await tx.execute<DefaultExposure>(defaultPrivilegesSql),guards,
      runtime:{exists:!!runtime.length,safe:!!runtime.length&&!Object.values(runtime[0]).some(Boolean),authority:runtime.length?await roleAuthority(tx,'dovetail_runtime',identity.administrator):null,privileges}};
  });
}
export function scramVerifier(password: string): string {
  // Store only a verifier in CREATE ROLE SQL, so server DDL logging cannot record the password.
  const salt=randomBytes(16),iterations=4096;
  // SCRAM uses PBKDF2, not Argon2; this is the database login, not an application password.
  const salted=scramKeys(password,salt,iterations);
  return 'SCRAM-SHA-256$'+iterations+':'+salt.toString('base64')+'$'+salted.stored+':'+salted.server;
}
function scramKeys(password: string,salt: Uint8Array,iterations: number): {stored: string;server: string} {
  const key=pbkdf2Sync(password,salt,iterations,32,'sha256');
  const client=createHmac('sha256',key).update('Client Key').digest();
  return {stored:createHash('sha256').update(client).digest('base64'),server:createHmac('sha256',key).update('Server Key').digest('base64')};
}
export async function provisionRuntime(database: Database,credential: string | { provider: 'neon' }): Promise<ProvisioningResult> {
  if(typeof credential==='string'&&!/^[\x21-\x7e]{24,256}$/.test(credential))throw new ConfigurationError('Runtime password must contain 24-256 printable ASCII characters without spaces');
  return database.transaction(async tx=>{
    const [{administrator,schema}]=await tx.execute<{administrator: string;schema: string}>('SELECT current_user AS administrator,current_schema() AS schema');
    if((await tx.execute("SELECT 1 FROM pg_roles WHERE rolname='dovetail_runtime'")).length)
      throw new ConfigurationError('dovetail_runtime already exists; run check and review its credentials/attributes explicitly');
    const identity=await ownerIdentity(tx);
    for(const row of await tx.execute<CatalogObject>(catalogObjectsSql,[schema])){
      if(dovetailObjects.tables.includes(row.name)&&row.owner!==identity.administratorOid)
        throw new ConfigurationError('Runtime provisioning requires the Dovetail table owner');
    }
    const createRole = 'CREATE ROLE dovetail_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD ';
    if (typeof credential === 'string') {
      await tx.execute(createRole + "'" + scramVerifier(credential) + "'");
    } else {
      // Neon requires an initial password to manage the role. Generate it inside the database,
      // then have the operator obtain the serving credential through Neon's password reset API.
      await tx.execute(`DO $$ BEGIN EXECUTE format('${createRole}%L', gen_random_uuid()::text || gen_random_uuid()::text); END $$`);
    }
    const [{admin}]=await tx.execute<{admin: boolean}>("SELECT COALESCE(bool_or(admin_option),false) AS admin FROM pg_auth_members WHERE roleid='dovetail_runtime'::regrole AND member=current_user::regrole");
    await tx.execute('GRANT dovetail_runtime TO '+quoteIdentifier(administrator)+(admin?' WITH INHERIT FALSE, SET TRUE':' WITH ADMIN TRUE, INHERIT FALSE, SET TRUE'));
    await reviewedRuntimeGrants(tx,schema);
    const [forbidden]=await tx.execute<Record<string,boolean>>(`SELECT
      has_schema_privilege('dovetail_runtime',$1,'CREATE') AS schema_create,
      has_table_privilege('dovetail_runtime',$2,'TRUNCATE') AS account_truncate,
      has_table_privilege('dovetail_runtime',$3,'UPDATE,DELETE,TRUNCATE') AS log_mutation,
      has_table_privilege('dovetail_runtime',$4,'TRUNCATE') AS counter_truncate,
      has_table_privilege('dovetail_runtime',$5,'SELECT,INSERT,UPDATE,DELETE') AS ledger_access,
      has_database_privilege('dovetail_runtime',current_database(),'CREATE') AS database_create,
      pg_has_role('dovetail_runtime',current_user,'SET') AS owner_switch,
      has_table_privilege('dovetail_runtime',$6,'INSERT,UPDATE,DELETE,TRUNCATE') AS policy_write`,[schema,schema+'.accounts',schema+'.logs',schema+'.uid_counter',schema+'._dovetail_migrations',schema+'.overwatch_policy']);
    if(Object.values(forbidden).some(Boolean))throw new ConfigurationError('Runtime inherits forbidden privileges; review PUBLIC/schema/database grants before provisioning');
    return {created:true,role:'dovetail_runtime',authority:await assertRoleControl(tx,'dovetail_runtime',administrator)};
  });
}
export function parseReceipt(value: unknown): RecoveryReceipt {
  if(!value||typeof value!=='object')throw new ConfigurationError('Invalid recovery receipt');
  const receipt=value as Partial<RecoveryReceipt>;
  if(receipt.version!==1||typeof receipt.id!=='string'||!receipt.target||!Array.isArray(receipt.roles)||!Array.isArray(receipt.schemas)
    ||!['pending','complete'].includes(receipt.status??'')||typeof receipt.target.endpoint!=='string'||typeof receipt.target.databaseName!=='string'
    ||typeof receipt.target.administrator!=='string'||!Number.isSafeInteger(receipt.target.databaseOid)||!Number.isSafeInteger(receipt.target.administratorOid))
    throw new ConfigurationError('Invalid recovery receipt');
  for(const role of [...receipt.roles,...receipt.schemas])if(!role||!( /^dovetail_[a-z0-9_]{1,54}$/.test(role.name)||['anon','authenticated','service_role'].includes(role.name))||!Number.isSafeInteger(role.oid)||role.oid<1)
    throw new ConfigurationError('Invalid recovery object identity');
  for(const schema of receipt.schemas)if(!Number.isSafeInteger(schema.ownerOid))throw new ConfigurationError('Invalid recovery schema owner');
  if(new Set(receipt.roles.map(role=>role.name)).size!==receipt.roles.length||new Set(receipt.schemas.map(schema=>schema.name)).size!==receipt.schemas.length)
    throw new ConfigurationError('Duplicate recovery object identity');
  return receipt as RecoveryReceipt;
}
export async function cleanupFixtures(database: Database,receipt: RecoveryReceipt,url: string,apply=false): Promise<CleanupResult> {
  parseReceipt(receipt);
  return database.transaction(async tx=>{
    const identity=await ownerIdentity(tx),target=receipt.target;
    if(endpointIdentity(url)!==target.endpoint||identity.databaseOid!==target.databaseOid||identity.databaseName!==target.databaseName
      ||identity.administratorOid!==target.administratorOid||identity.administrator!==target.administrator)
      throw new ConfigurationError('Recovery target identity differs; nothing was removed');
    const result: CleanupResult={apply,roles:[],schemas:[],absent:[]};
    const allowedRoleOids=receipt.roles.map(role=>role.oid),allowedNamespaceOids=receipt.schemas.map(schema=>schema.oid);
    for(const role of receipt.roles){
      const [actual]=await tx.execute<{oid: number}>('SELECT oid FROM pg_roles WHERE rolname=$1',[role.name]);
      if(!actual){result.absent.push(role.name);continue;}
      if(actual.oid!==role.oid)throw new ConfigurationError('Recovery role OID changed: '+role.name);
      await assertRoleControl(tx,role.name,identity.administrator);
      const externalMembership=await tx.execute(`SELECT 1 FROM pg_auth_members WHERE (roleid=$1 OR member=$1)
        AND NOT (roleid=ANY($2::oid[]) AND (member=ANY($2::oid[]) OR member=$3))`,[role.oid,allowedRoleOids,identity.administratorOid]);
      if(externalMembership.length)throw new ConfigurationError('Unexpected external role membership: '+role.name);
      const dependencies=await tx.execute(`SELECT 1 FROM pg_shdepend d WHERE d.refclassid='pg_authid'::regclass AND d.refobjid=$1
        AND NOT (d.dbid=$2 AND (
          (d.classid='pg_namespace'::regclass AND d.objid=ANY($3::oid[])) OR
          (d.classid='pg_class'::regclass AND EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=d.objid AND c.relnamespace=ANY($3::oid[]))) OR
          (d.classid='pg_proc'::regclass AND EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=d.objid AND p.pronamespace=ANY($3::oid[]))) OR
          (d.classid='pg_type'::regclass AND EXISTS(SELECT 1 FROM pg_type t WHERE t.oid=d.objid AND t.typnamespace=ANY($3::oid[]))) OR
          (d.classid='pg_policy'::regclass AND EXISTS(SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE p.oid=d.objid AND c.relnamespace=ANY($3::oid[]))) OR
          (d.classid='pg_default_acl'::regclass AND EXISTS(SELECT 1 FROM pg_default_acl a WHERE a.oid=d.objid AND a.defaclrole=$1 AND (a.defaclnamespace=0 OR a.defaclnamespace=ANY($3::oid[]))))))`,[role.oid,identity.databaseOid,allowedNamespaceOids]);
      if(dependencies.length)throw new ConfigurationError('Unexpected external role dependency: '+role.name);
      result.roles.push(role.name);
    }
    for(const schema of receipt.schemas){
      const [actual]=await tx.execute<{oid: number;ownerOid: number}>('SELECT oid,nspowner AS "ownerOid" FROM pg_namespace WHERE nspname=$1',[schema.name]);
      if(!actual){result.absent.push(schema.name);continue;}
      if(actual.oid!==schema.oid||actual.ownerOid!==schema.ownerOid||!allowedRoleOids.includes(actual.ownerOid))
        throw new ConfigurationError('Recovery schema identity changed: '+schema.name);
      const outsiders=await tx.execute(`SELECT 1 FROM pg_class WHERE relnamespace=$1 AND NOT relowner=ANY($2::oid[])
        UNION ALL SELECT 1 FROM pg_proc WHERE pronamespace=$1 AND NOT proowner=ANY($2::oid[])`,[schema.oid,allowedRoleOids]);
      const incoming=await tx.execute(`SELECT 1 FROM pg_depend d WHERE d.deptype='n' AND (
        (d.refclassid='pg_class'::regclass AND d.refobjid IN (SELECT oid FROM pg_class WHERE relnamespace=$1)) OR
        (d.refclassid='pg_proc'::regclass AND d.refobjid IN (SELECT oid FROM pg_proc WHERE pronamespace=$1)))
        AND NOT ((d.classid='pg_class'::regclass AND d.objid IN (SELECT oid FROM pg_class WHERE relnamespace=ANY($2::oid[]))) OR
          (d.classid='pg_proc'::regclass AND d.objid IN (SELECT oid FROM pg_proc WHERE pronamespace=ANY($2::oid[]))) OR
          (d.classid='pg_rewrite'::regclass AND d.objid IN (SELECT r.oid FROM pg_rewrite r JOIN pg_class c ON c.oid=r.ev_class WHERE c.relnamespace=ANY($2::oid[]))) OR
          (d.classid='pg_constraint'::regclass AND d.objid IN (SELECT oid FROM pg_constraint WHERE connamespace=ANY($2::oid[]))) OR
          (d.classid='pg_type'::regclass AND d.objid IN (SELECT oid FROM pg_type WHERE typnamespace=ANY($2::oid[]))) OR
          (d.classid='pg_policy'::regclass AND d.objid IN (SELECT p.oid FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE c.relnamespace=ANY($2::oid[]))) OR
          (d.classid='pg_trigger'::regclass AND d.objid IN (SELECT t.oid FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=ANY($2::oid[]))))`,[schema.oid,allowedNamespaceOids]);
      if(outsiders.length||incoming.length)throw new ConfigurationError('Unexpected external schema dependency or ownership: '+schema.name);
      result.schemas.push(schema.name);
    }
    if(apply){
      await tx.execute("SELECT set_config('lock_timeout','250ms',true),set_config('statement_timeout','1s',true)");
      // Remove only discovered fixture objects using RESTRICT; any unsupported dependency rolls everything back.
      for(const schema of result.schemas){
        const owner=receipt.roles.find(role=>role.oid===receipt.schemas.find(item=>item.name===schema)?.ownerOid);
        if(!owner)throw new ConfigurationError('Missing registered schema owner');
        await tx.execute('SET LOCAL ROLE '+quoteIdentifier(owner.name));
        const objects=await tx.execute<CatalogObject>(catalogObjectsSql,[schema]);
        for(const object of objects.filter(o=>o.kind==='views')){
          const [{kind}]=await tx.execute<{kind: string}>('SELECT relkind::text AS kind FROM pg_class WHERE oid=$1',[object.oid]);
          await tx.execute('DROP '+(kind==='m'?'MATERIALIZED VIEW ':'VIEW ')+object.identity+' RESTRICT');
        }
        const tables=objects.filter(o=>o.kind==='tables');
        if(tables.length)await tx.execute('DROP TABLE '+tables.map(object=>object.identity).join(',')+' RESTRICT');
        for(const object of objects.filter(o=>o.kind==='sequences')){
          if((await tx.execute('SELECT 1 FROM pg_class WHERE oid=$1',[object.oid])).length)await tx.execute('DROP SEQUENCE '+object.identity+' RESTRICT');
        }
        for(const object of objects.filter(o=>o.kind==='functions'||o.kind==='procedures'))await tx.execute('DROP '+(object.kind==='functions'?'FUNCTION ':'PROCEDURE ')+object.identity+' RESTRICT');
        for(const kind of ['TABLES','SEQUENCES','ROUTINES'])await tx.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA '+quoteIdentifier(schema)+' REVOKE ALL ON '+kind+' FROM PUBLIC');
        await tx.execute('DROP SCHEMA '+quoteIdentifier(schema)+' RESTRICT');
        await tx.execute('SET LOCAL ROLE '+quoteIdentifier(identity.administrator));
      }
      for(const name of [...result.roles].reverse()){
        await tx.execute('SET LOCAL ROLE '+quoteIdentifier(name));
        await tx.execute('ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON ROUTINES TO PUBLIC');
        await tx.execute('SET LOCAL ROLE '+quoteIdentifier(identity.administrator));
        await tx.execute('DROP ROLE '+quoteIdentifier(name));
      }
    }
    return result;
  });
}
export async function probeOwner(database: Database,url: string): Promise<{passed: boolean;checks: string[];receipt: string}> {
  const journal=await createReceipt(database,url,'probe'),suffix=crypto.randomUUID().replaceAll('-','');
  const creator='dovetail_probe_owner_'+suffix,child='dovetail_probe_child_'+suffix,schema='dovetail_probe_schema_'+suffix;
  let primary: unknown;
  try{
    const parent=await createControlledRole(database,creator,'NOLOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOINHERIT NOBYPASSRLS',undefined,role=>journal.role(role));
    await createControlledRole(database,child,'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',creator,role=>journal.role(role));
    await database.transaction(async tx=>{
      await tx.execute('CREATE SCHEMA '+quoteIdentifier(schema)+' AUTHORIZATION '+quoteIdentifier(creator));
      const [{oid}]=await tx.execute<{oid: number}>('SELECT oid FROM pg_namespace WHERE nspname=$1',[schema]);journal.schema({name:schema,oid,ownerOid:parent.oid});
      await tx.execute('SET LOCAL ROLE '+quoteIdentifier(creator));
      await tx.execute('CREATE TABLE '+quoteIdentifier(schema)+'.editable(id integer)');
      await tx.execute('ALTER TABLE '+quoteIdentifier(schema)+'.editable ADD COLUMN editable text');
      await tx.execute('ALTER TABLE '+quoteIdentifier(schema)+'.editable DROP COLUMN editable');
      await tx.execute('CREATE FUNCTION '+quoteIdentifier(schema)+'.editable() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$');
      await tx.execute('DROP FUNCTION '+quoteIdentifier(schema)+'.editable()');await tx.execute('DROP TABLE '+quoteIdentifier(schema)+'.editable');
      await tx.execute('DROP SCHEMA '+quoteIdentifier(schema));
    });
    await database.execute('DROP ROLE '+quoteIdentifier(creator));
    await assertRoleControl(database,child,journal.receipt.target.administrator);
    await database.execute('DROP ROLE '+quoteIdentifier(child));
  }catch(error){primary=error;}
  try{await cleanupFixtures(database,journal.receipt,url,true);journal.complete();}
  catch(error){if(primary)throw new AggregateError([primary,error],'Owner probe and cleanup failed');throw error;}
  if(primary)throw primary;
  return {passed:true,checks:['atomic role administration','schema/table/column/function ownership','child cleanup after creator deletion'],receipt:journal.path};
}

// Idempotent grant repair for the existing reviewed runtime; never changes login credentials or role flags.
export async function reviewedRuntimeGrants(tx:SqlExecutor,schema:string,role='dovetail_runtime'){
    if(!/^dovetail_[a-z0-9_]{1,54}$/.test(role))throw new ConfigurationError('Invalid runtime role');
    const recipient=quoteIdentifier(role);
    await tx.execute('GRANT USAGE ON SCHEMA '+quoteIdentifier(schema)+' TO '+recipient);
    const q=(name: string)=>quoteIdentifier(schema)+'.'+quoteIdentifier(name);
    await tx.execute('GRANT SELECT,INSERT,UPDATE,DELETE ON '+['accounts','posts','versions','modules','sessions','storage_objects','rate_windows'].map(q).join(',')+' TO '+recipient);
    await tx.execute('GRANT SELECT,INSERT ON '+q('logs')+' TO '+recipient);
    await tx.execute('REVOKE ALL ON '+q('overwatch_policy')+' FROM '+recipient);
    await tx.execute('GRANT SELECT ON '+q('overwatch_policy')+' TO '+recipient);
    await tx.execute('GRANT EXECUTE ON FUNCTION '+q('overwatch_runtime_duty')+'() TO '+recipient);
    await tx.execute('GRANT SELECT,UPDATE ON '+q('uid_counter')+' TO '+recipient);
    await tx.execute('GRANT USAGE,SELECT ON SEQUENCE '+['logs_id_seq','versions_id_seq'].map(q).join(',')+' TO '+recipient);
    if (role === 'dovetail_runtime') {
        await tx.execute('GRANT SELECT,INSERT,UPDATE ON '+feedingMutableTables.map(q).join(',')+' TO '+recipient);
        await tx.execute('GRANT SELECT,INSERT ON '+feedingInsertOnlyTables.map(q).join(',')+' TO '+recipient);
        await tx.execute('GRANT DELETE ON '+q('feeding_remembered')+' TO '+recipient);
        await tx.execute('GRANT USAGE,SELECT ON SEQUENCE '+q('feeding_public_ids')+' TO '+recipient);
    }

}
export async function assertRuntimePrivileges(tx: SqlExecutor, schema: string, role: string): Promise<void> {
  const [unsafe] = await tx.execute<Record<string, boolean>>(
    "SELECT has_schema_privilege($1,$2,'CREATE') AS schema_create,has_table_privilege($1,$3,'TRUNCATE') AS truncate,has_table_privilege($1,$4,'DELETE,UPDATE,TRUNCATE') AS log_write,has_table_privilege($1,$5,'SELECT,INSERT,UPDATE,DELETE') AS ledger_access,has_database_privilege($1,current_database(),'CREATE') AS database_create,pg_has_role($1,current_user,'SET') AS owner_set,has_table_privilege($1,$6,'INSERT,UPDATE,DELETE,TRUNCATE') AS policy_write",
    [role, schema, schema+'.accounts', schema+'.logs', schema+'._dovetail_migrations', schema+'.overwatch_policy']);
  const memberships = await tx.execute('SELECT 1 FROM pg_auth_members WHERE member=$1::regrole AND (inherit_option OR set_option)', [role]);
  const truncation = await tx.execute("SELECT 1 FROM pg_class WHERE relnamespace=$1::regnamespace AND relname=ANY($2::text[]) AND relkind IN ('r','p') AND has_table_privilege($3,oid,'TRUNCATE')", [schema, dovetailObjects.tables, role]);
  if (!unsafe || Object.values(unsafe).some(Boolean) || memberships.length || truncation.length) throw new ConfigurationError('Unsafe existing runtime privileges; review before granting');
}
export async function grantRuntime(database:Database):Promise<{role:string;granted:true}>{
  return database.transaction(async tx=>{
    const [{schema,administrator}]=await tx.execute<{schema:string;administrator:string}>('SELECT current_schema() AS schema,current_user AS administrator');
    const [role]=await tx.execute<Record<string,boolean>>("SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolbypassrls FROM pg_roles WHERE rolname='dovetail_runtime'");
    if(!role||Object.values(role).some(Boolean))throw new ConfigurationError('Existing safe dovetail_runtime role is required');
    await assertRoleControl(tx,'dovetail_runtime',administrator);
    const owner=await ownerIdentity(tx);
    const objects=await tx.execute<CatalogObject>(catalogObjectsSql,[schema]);
    if(objects.filter(o=>dovetailObjects.tables.includes(o.name)).some(o=>o.owner!==owner.administratorOid))throw new ConfigurationError('Runtime grants require the Dovetail table owner');
    await assertRuntimePrivileges(tx, schema, 'dovetail_runtime');
    await reviewedRuntimeGrants(tx,schema);return {role:'dovetail_runtime',granted:true};
  });
}

const invoked=process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(invoked){
  let database: DatabaseAdapter|undefined;
  try{
    const [command,...args]=process.argv.slice(2);
    if(!['check','probe','provision-runtime','provision-neon-runtime','grant-runtime','cleanup-fixtures'].includes(command)||args.some(arg=>arg!=='--apply'&&!arg.startsWith('--receipt=')))
      throw new ConfigurationError('Usage: bun run db:admin check|probe|provision-runtime|provision-neon-runtime|grant-runtime|cleanup-fixtures [--receipt=PATH] [--apply]');
    const url=process.env.DATABASE_URL_DIRECT;if(!url)throw new ConfigurationError('DATABASE_URL_DIRECT is required for owner administration');
    if(command!=='cleanup-fixtures'&&args.length)throw new ConfigurationError('Only cleanup-fixtures accepts receipt/apply options');
    database=createPostgresAdapter({url,schema:process.env.DOVETAIL_DATABASE_SCHEMA??'public'});
    const path=args.find(arg=>arg.startsWith('--receipt='))?.slice(10);
    const result=command==='check'?await checkDatabase(database):command==='probe'?await probeOwner(database,url):command==='provision-runtime'
      ?await provisionRuntime(database,process.env.DATABASE_RUNTIME_PASSWORD??'')
      :command==='provision-neon-runtime'?await provisionRuntime(database,{provider:'neon'})
      :command==='grant-runtime'?await grantRuntime(database)
      :path?await cleanupFixtures(database,parseReceipt(JSON.parse(readFileSync(path,'utf8'))),url,args.includes('--apply'))
      :(()=>{throw new ConfigurationError('--receipt is required for fixture cleanup');})();
    console.log(JSON.stringify(result,null,2));
  }catch(error){
    // Database errors can embed SQL/verifiers/credentials. Only our static configuration errors are printable.
    console.error(error instanceof ConfigurationError?error.message:'Owner administration failed; no credentials were printed. Inspect the target permissions and recovery receipt.');process.exitCode=1;
  }finally{try{await database?.close();}catch{console.error('Owner connection close failed; credentials withheld.');process.exitCode=1;}}
}
