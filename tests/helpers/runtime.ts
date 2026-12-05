// Restricted-role test adapter. Only setup/cleanup use the migration owner.
import {fixtureRoles,runWithCleanup} from './fixture-roles.ts';
import type { Database, DatabaseTransaction } from '../../core/lib/db.ts';
import { reviewedRuntimeGrants } from '../../scripts/database-admin.ts';
export const postgresTestTimeout = Number(process.env.TEST_DATABASE_TIMEOUT_MS ?? 30000);
if (!Number.isSafeInteger(postgresTestTimeout) || postgresTestTimeout < 30000 || postgresTestTimeout > 600000)
  throw new Error('TEST_DATABASE_TIMEOUT_MS must be an integer from 30000 to 600000');

export async function grantCreatedTestRole(owner: Database, role: string) {
  const [{allowed, ownerRole}] = await  (owner.execute(`SELECT current_user AS "ownerRole", pg_has_role(current_user,$1,'SET') AS allowed`, [role]) as Promise<Array<{"ownerRole": string; "allowed": boolean}>>);
  if (!allowed) {

    const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
    await owner.execute('GRANT ' + quote(role) + ' TO ' + quote(ownerRole) + ' WITH SET TRUE, INHERIT FALSE');
  }
}

export async function withRuntimeDatabase(owner: Database, callback: RuntimeFixtureCallback, feeding = false) {
  const [{schema}]=await  (owner.execute('SELECT current_schema() AS schema') as Promise<Array<{"schema": string}>>);
  if(schema==='public'||!/^dovetail_[a-z0-9_]+$/.test(schema))throw new Error('Runtime tests require an isolated Dovetail schema');
  const roles=await  (owner.execute("SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolbypassrls FROM pg_roles WHERE rolname='dovetail_runtime'") as Promise<Array<{"rolsuper": boolean; "rolcreatedb": boolean; "rolcreaterole": boolean; "rolinherit": boolean; "rolbypassrls": boolean}>>);
  const created=!roles.length;
  if(!created&&Object.values(roles[0]).some(Boolean))throw new Error('Unsafe existing runtime role');
  if(created)await fixtureRoles(owner).create(owner,'dovetail_runtime','NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
  return runWithCleanup(async()=>{
    if(created)await grantCreatedTestRole(owner,'dovetail_runtime');
    await owner.execute(`GRANT USAGE ON SCHEMA "${schema}" TO dovetail_runtime`);
    await owner.execute('GRANT SELECT,INSERT,UPDATE,DELETE ON accounts,posts,versions,modules,sessions TO dovetail_runtime');
    if((await owner.execute("SELECT to_regclass('storage_objects') AS object"))[0].object)await owner.execute('GRANT SELECT,INSERT,UPDATE,DELETE ON storage_objects TO dovetail_runtime');
    if((await owner.execute("SELECT to_regclass('rate_windows') AS object"))[0].object)await owner.execute('GRANT SELECT,INSERT,UPDATE,DELETE ON rate_windows TO dovetail_runtime');
    if((await owner.execute("SELECT to_regclass('overwatch_policy') AS object"))[0].object)await owner.execute('GRANT SELECT ON overwatch_policy TO dovetail_runtime');
    if((await owner.execute("SELECT to_regprocedure('overwatch_runtime_duty()') AS object"))[0].object)await owner.execute('GRANT EXECUTE ON FUNCTION overwatch_runtime_duty() TO dovetail_runtime');
    await owner.execute('GRANT SELECT,INSERT ON logs TO dovetail_runtime');
    await owner.execute('GRANT SELECT,UPDATE ON uid_counter TO dovetail_runtime');
    await owner.execute(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA "${schema}" TO dovetail_runtime`);

    if (feeding) await owner.transaction(tx => reviewedRuntimeGrants(tx, schema));
    const wrap=(database: Database): RuntimeWrapperReturn=>{

      const transaction=<T>(callback: (tx: DatabaseTransaction) => Promise<T>)=>database.transaction(async tx=>{
        await tx.execute('SET LOCAL ROLE dovetail_runtime');
        return callback(tx);
      });
      return {transaction,execute:(sql,args)=>transaction(tx=>tx.execute(sql,args)),
        nextCounter:name=>transaction(tx=>tx.nextCounter(name))};
    };
    await callback(wrap(owner),wrap);
  },()=>[
    () => owner.execute(`REVOKE ALL ON ALL TABLES IN SCHEMA "${schema}" FROM dovetail_runtime`),
    () => owner.execute(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${schema}" FROM dovetail_runtime`),
    () => owner.execute(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "${schema}" FROM dovetail_runtime`),
    () => owner.execute(`REVOKE ALL ON SCHEMA "${schema}" FROM dovetail_runtime`),
    async () => {if(created)await fixtureRoles(owner).drop('dovetail_runtime');},
  ]);
}

// Malformed fixtures cross the runtime validation boundary deliberately.
export type MalformedInput<T> = T extends readonly unknown[] ? unknown[] : T extends object ? {[K in keyof T]: MalformedInput<T[K]>} & Record<string, unknown> : unknown;

export type RuntimeWrapperReturn = Database;
export type RuntimeWrapper = (database: Database) => RuntimeWrapperReturn;
export type RuntimeFixtureCallback = (database: Database, wrap: RuntimeWrapper) => Promise<void>;
export type CapturedOutcome<Value> = { value?: Value; error?: Error & { reason?: string } };
