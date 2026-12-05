// Shared catalog assertions: every fixture object is discovered without inventory filtering.
import { expect } from 'bun:test';
import type { Database, DatabaseTransaction } from '../../core/lib/db.ts';
import { applyMigrations,dovetailObjects,feedingMutableTables,feedingInsertOnlyTables } from '../../scripts/migrate.ts';
import { assertPrivateDefaults,assertPrivateSchema,assertInventory,catalogObjectsSql } from '../../scripts/database-privileges.ts';
import type { CatalogObject } from '../../scripts/database-privileges.ts';
import {fixtureRoles,runWithCleanup,quoteIdentifier} from '../../tests/helpers/fixture-roles.ts';
import {withAdditionalAuditRecipients} from '../../tests/helpers/privilege-audit.ts';
const roles=['anon','authenticated','service_role'];
async function errorOf(operation: Promise<unknown>) {
  const error=await operation.then(()=>undefined,error=>error);
  expect(error).toBeInstanceOf(Error);return error as Error;
}
function messages(error: unknown): string {
  if(!error||typeof error!=='object')return '';
  const value=error as Error & {cause?: unknown};return value.message+' '+messages(value.cause);
}
async function schemaOf(db: Database){return (await db.execute<{schema: string}>('SELECT current_schema() AS schema'))[0].schema;}
async function withProviders(db: Database,operation: () => Promise<void>){
  const created: string[]=[];const schema=await schemaOf(db),registry=fixtureRoles(db);
  return runWithCleanup(async()=>{
    for(const role of roles){
      if(!(await db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).length){await registry.create(db,role);created.push(role);}
    }
    await operation();
  },()=>created.flatMap(role=>[
    ...['TABLES','SEQUENCES','ROUTINES'].flatMap(kind=>[
      ()=>db.execute('REVOKE ALL ON ALL '+kind+' IN SCHEMA '+quoteIdentifier(schema)+' FROM '+quoteIdentifier(role)),
      ()=>db.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA '+quoteIdentifier(schema)+' REVOKE ALL ON '+kind+' FROM '+quoteIdentifier(role)),
    ]),
    ()=>registry.drop(role),
  ]));
}
const inTransaction=(tx: DatabaseTransaction)=>({transaction:<T>(callback: (tx: DatabaseTransaction) => Promise<T>)=>callback(tx)});
export async function runDefaultCatalogContract(db: Database){
  const schema=await schemaOf(db);
  await applyMigrations(db);await applyMigrations(db);
  await db.transaction(assertPrivateDefaults);await assertPrivateSchema(db,schema);await assertInventory(db,schema,dovetailObjects);
  const objectCount = Object.values(dovetailObjects).reduce((sum, objects) => sum + objects.length, 0);
  expect((await db.execute<CatalogObject>(catalogObjectsSql,[schema])).length).toBe(objectCount);
  // New objects must already be private before any repair invocation.
  const rollback=await errorOf(db.transaction(async tx=>{
    await tx.execute('CREATE TABLE unlisted_future_table(id integer) PARTITION BY RANGE(id)');
    await tx.execute('CREATE TABLE future_partition PARTITION OF unlisted_future_table FOR VALUES FROM (0) TO (10)');
    await tx.execute('CREATE SEQUENCE future_sequence');
    await tx.execute('CREATE VIEW future_view AS SELECT id FROM unlisted_future_table');
    await tx.execute('CREATE MATERIALIZED VIEW future_materialized AS SELECT id FROM unlisted_future_table');
    await tx.execute('CREATE FUNCTION future_function(value integer) RETURNS integer LANGUAGE sql AS $$ SELECT value $$');
    await tx.execute('CREATE PROCEDURE future_procedure() LANGUAGE sql AS $$ SELECT 1 $$');
    await assertPrivateSchema(tx,schema);
    const error=await errorOf(assertInventory(tx,schema,dovetailObjects));
    expect(error.message).toContain('unlisted_future_table');
    const actual=await tx.execute<CatalogObject>(catalogObjectsSql,[schema]);
    for(const kind of ['tables','sequences','views','functions','procedures'])expect(actual.some(row=>row.kind===kind&&row.name.startsWith('future_'))).toBe(true);
    throw new Error('rollback private future objects');
  }));
  expect(messages(rollback)).toContain('rollback private future objects');
  await assertInventory(db,schema,dovetailObjects);
  const unsupported=await errorOf(db.transaction(async tx=>{
    await tx.execute("CREATE TYPE unsupported_future_type AS ENUM ('value')");await assertPrivateSchema(tx,schema);
  }));
  expect(messages(unsupported)).toContain('Unsupported independently grantable object class');
  await assertPrivateSchema(db,schema);
}
export async function runProviderAuditContract(db: Database){
  await withProviders(db,async()=>{
    const schema=await schemaOf(db);
    for(const kind of ['TABLES','SEQUENCES','ROUTINES'])await db.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA "'+schema+'" GRANT ALL ON '+kind+' TO PUBLIC,anon,authenticated,service_role');
    await applyMigrations(db);
    await db.transaction(assertPrivateDefaults);await assertPrivateSchema(db,schema);await assertInventory(db,schema,dovetailObjects);
    await runDefaultCatalogContract(db);
    await db.execute('GRANT SELECT (uid) ON accounts TO anon WITH GRANT OPTION');
    const column=await errorOf(assertPrivateSchema(db,schema));
    expect(column.message).toContain('accounts column uid anon SELECT WITH GRANT OPTION');
    await applyMigrations(db);await assertPrivateSchema(db,schema);
    // Restoring unsafe defaults is transactional: prove the scanner catches an omitted revoke.
    const mutation=await errorOf(db.transaction(async tx=>{
      await tx.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA "'+schema+'" GRANT SELECT ON TABLES TO anon');
      await tx.execute('CREATE TABLE unrevoked_new_table(id integer)');
      await tx.execute('ALTER TABLE unrevoked_new_table ENABLE ROW LEVEL SECURITY');
      await assertPrivateSchema(tx,schema);
    }));
    expect(messages(mutation)).toContain('unrevoked_new_table anon SELECT');
    await assertPrivateSchema(db,schema);await assertInventory(db,schema,dovetailObjects);await db.transaction(assertPrivateDefaults);
    const drift=await errorOf(db.transaction(async tx=>{
      await tx.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA "'+schema+'" GRANT SELECT ON TABLES TO authenticated');
      await applyMigrations(inTransaction(tx));
    }));
    expect(messages(drift)).toContain('Unsafe migration-owner defaults');
    await db.transaction(assertPrivateDefaults);
    // Only disposable roles receive membership changes; actual providers stay audited too.
    const id=crypto.randomUUID().replaceAll('-',''),child='dovetail_recipient_'+id,parent='dovetail_parent_'+id;
    const registry=fixtureRoles(db);await registry.create(db,child);await registry.create(db,parent);
    const audit=withAdditionalAuditRecipients(db,[child]);
    await runWithCleanup(async()=>{
      await db.execute('GRANT '+quoteIdentifier(parent)+' TO '+quoteIdentifier(child)+' WITH INHERIT TRUE, SET FALSE');
      await db.execute('GRANT SELECT ON accounts TO '+quoteIdentifier(parent)+' WITH GRANT OPTION');
      const inherited=await errorOf(assertPrivateSchema(audit,schema));
      expect(inherited.message).toContain('accounts '+child+' SELECT WITH GRANT OPTION (inherited)');
      const ownership=await errorOf(audit.transaction(async tx=>{
        await tx.execute('GRANT USAGE,CREATE ON SCHEMA '+quoteIdentifier(schema)+' TO '+quoteIdentifier(parent));
        await tx.execute('GRANT '+quoteIdentifier(parent)+' TO current_user WITH SET TRUE, INHERIT FALSE');
        await tx.execute('SET LOCAL ROLE '+quoteIdentifier(parent));await tx.execute('CREATE TABLE provider_owned_table(id integer)');
        await tx.execute('RESET ROLE');await assertPrivateSchema(tx,schema);
      }));
      expect(messages(ownership)).toContain('provider_owned_table '+child);
      const wrongOwner=await errorOf(audit.transaction(async tx=>{
        await tx.execute('GRANT USAGE,CREATE ON SCHEMA '+quoteIdentifier(schema)+' TO '+quoteIdentifier(parent));
        await tx.execute('GRANT '+quoteIdentifier(parent)+' TO current_user WITH SET TRUE, INHERIT FALSE');
        await tx.execute('ALTER TABLE accounts OWNER TO '+quoteIdentifier(parent));
        await applyMigrations(inTransaction(tx));
      }));
      expect(messages(wrongOwner)).toContain('Dovetail ownership mismatch');
      const repair=await errorOf(applyMigrations(audit));
      expect(messages(repair)).toContain('Forbidden inherited/remaining Dovetail privileges');
      await db.execute('GRANT '+quoteIdentifier(parent)+' TO '+quoteIdentifier(child)+' WITH INHERIT FALSE, SET TRUE');
      const switched=await errorOf(assertPrivateSchema(audit,schema));
      expect(switched.message).toContain('accounts '+child+' SELECT WITH GRANT OPTION (SET ROLE)');
      expect(messages(await errorOf(applyMigrations(audit)))).toContain('Forbidden inherited/remaining Dovetail privileges');
    },()=>[
      ()=>db.execute('REVOKE ALL ON accounts FROM '+quoteIdentifier(parent)),
      ()=>registry.drop(child),
      ()=>registry.drop(parent),
    ]);
    await assertPrivateSchema(db,schema);
    const rls=await db.execute<{relname: string}>("SELECT relname FROM pg_class WHERE relnamespace=$1::regnamespace AND relrowsecurity ORDER BY relname",[schema]);
    expect(rls.map(row=>row.relname)).toEqual(['accounts','logs','modules','overwatch_policy','posts','rate_windows','sessions','storage_objects','uid_counter','versions',...feedingMutableTables,...feedingInsertOnlyTables].sort());
  });
}
export async function runGlobalDefaultRejectionContract(db: Database){
  await withProviders(db,async()=>{
    for(const grant of ['SELECT ON TABLES TO anon','USAGE ON SEQUENCES TO authenticated','EXECUTE ON ROUTINES TO service_role','SELECT ON TABLES TO PUBLIC']){
      const failure=await errorOf(db.transaction(async tx=>{
        await tx.execute('ALTER DEFAULT PRIVILEGES GRANT '+grant);
        await applyMigrations(inTransaction(tx));
      }));
      expect(messages(failure)).toContain('unsafe global defaults for migration owner');
      expect((await db.execute("SELECT to_regclass('_dovetail_migrations') AS ledger"))[0].ledger).toBeNull();
    }
    await applyMigrations(db);await db.transaction(assertPrivateDefaults);
    await assertPrivateSchema(db,await schemaOf(db));
  });
}
