// Shared owner-control checks; all objects live inside disposable fixture schemas.
import {expect} from 'bun:test';
import type {Database} from '../../core/lib/db.ts';
import {applyMigrations} from '../../scripts/migrate.ts';
import {fixtureRoles,runWithCleanup,quoteIdentifier} from '../../tests/helpers/fixture-roles.ts';
import {assertRoleControl,ownerIdentity,cleanupFixtures,endpointIdentity} from '../../scripts/database-admin.ts';
import type {RecoveryReceipt} from '../../scripts/database-admin.ts';
// Settle network promises before Bun's synchronous assertion matcher (Windows/Bun 1.3.14).
async function rejected(promise: Promise<unknown>,message?: string): Promise<void>{
  const error=await promise.then(()=>undefined,error=>error);
  expect(error).toBeInstanceOf(Error);
  if(message)expect(()=>{throw error;}).toThrow(message);
}
export async function runOwnerMaintenanceContract(db: Database): Promise<void>{
  await applyMigrations(db);
  await db.execute('ALTER TABLE accounts ADD COLUMN owner_edit_test text');
  await db.execute('ALTER TABLE accounts DROP COLUMN owner_edit_test');
  await db.execute('CREATE TABLE owner_edit_test(id integer)');
  await db.execute('CREATE FUNCTION owner_edit_test() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$');
  await db.execute('DROP FUNCTION owner_edit_test()');await db.execute('DROP TABLE owner_edit_test');
  await db.execute("INSERT INTO logs(action,outcome) VALUES ('owner-maintenance-test','success')");
  const count=()=>db.execute<{count: number}>("SELECT count(*)::integer AS count FROM logs WHERE action='owner-maintenance-test'");
  await rejected(db.transaction(async tx=>{
    await tx.execute("SELECT set_config('lock_timeout','250ms',true),set_config('statement_timeout','1s',true)");
    await tx.execute('ALTER TABLE logs DISABLE TRIGGER logs_append_only');
    await tx.execute("DELETE FROM logs WHERE action='owner-maintenance-test'");
    throw new Error('Expected owner maintenance interruption');
  }));
  expect((await count())[0].count).toBe(1);
  await rejected(db.execute("DELETE FROM logs WHERE action='owner-maintenance-test'"));
  await db.transaction(async tx=>{
    await tx.execute("SELECT set_config('lock_timeout','250ms',true),set_config('statement_timeout','1s',true)");
    await tx.execute('ALTER TABLE logs DISABLE TRIGGER logs_append_only');
    await tx.execute("DELETE FROM logs WHERE action='owner-maintenance-test'");
    await tx.execute('ALTER TABLE logs ENABLE TRIGGER logs_append_only');
    await tx.execute("INSERT INTO logs(action,outcome,event_class,event_kind) VALUES ('explicit-owner-maintenance','success','mandatory','maintenance')");
  });
  expect((await count())[0].count).toBe(0);
  await rejected(db.execute("DELETE FROM logs WHERE action='explicit-owner-maintenance'"));
  const [state]=await db.execute<{enabled: string;rls: boolean}>("SELECT t.tgenabled::text AS enabled,c.relrowsecurity AS rls FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=current_schema()::regnamespace AND t.tgname='logs_append_only'");
  expect(state).toEqual({enabled:'O',rls:true});
}
export async function runNonSuperuserControlContract(db: Database): Promise<void>{
  const registry=fixtureRoles(db),id=crypto.randomUUID().replaceAll('-','');
  const administrator='dovetail_administrator_'+id,creator='dovetail_temporary_'+id,child='dovetail_child_'+id;
  await registry.create(db,administrator,'NOLOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOINHERIT NOBYPASSRLS');
  const admin: Database={...db,transaction:callback=>db.transaction(async tx=>{await tx.execute('SET LOCAL ROLE '+quoteIdentifier(administrator));return callback(tx);}),
    execute:(query,args)=>db.transaction(async tx=>{await tx.execute('SET LOCAL ROLE '+quoteIdentifier(administrator));return tx.execute(query,args);})};
  const [{superuser}]=await admin.execute<{superuser: boolean}>('SELECT rolsuper AS superuser FROM pg_roles WHERE rolname=current_user');expect(superuser).toBe(false);
  const created: string[]=[];
  await runWithCleanup(async()=>{
    await registry.create(admin,creator,'NOLOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOINHERIT NOBYPASSRLS');created.push(creator);
    await registry.create(admin,child,'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');created.push(child);
    await registry.administrator.execute('GRANT '+quoteIdentifier(child)+' TO '+quoteIdentifier(creator)+' WITH ADMIN TRUE, INHERIT FALSE, SET TRUE');
    expect(await assertRoleControl(admin,child,administrator)).toEqual({canCreate:true,admin:true,canSet:true,inherits:false});
    await admin.execute('DROP ROLE '+quoteIdentifier(creator));
    expect(await assertRoleControl(admin,child,administrator)).toEqual({canCreate:true,admin:true,canSet:true,inherits:false});
    await admin.execute('DROP ROLE '+quoteIdentifier(child));
    expect(await db.execute('SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])',[[creator,child]])).toEqual([]);
  },()=>[
    ...created.reverse().map(name=>async()=>{if((await db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[name])).length)await registry.drop(name);}),
    ()=>registry.drop(administrator),
  ]);
}
export async function runReceiptRecoveryContract(db: Database): Promise<void>{
  const registry=fixtureRoles(db),administrator=registry.administrator,id=crypto.randomUUID().replaceAll('-','');
  const name='dovetail_recovery_'+id;const role=await registry.create(administrator,name,'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
  const target={...await ownerIdentity(administrator),endpoint:endpointIdentity('postgres://localhost/fixture')};
  const receipt: RecoveryReceipt={version:1,id,status:'pending',target,roles:[role],schemas:[]};
  try{
    await rejected(cleanupFixtures(administrator,receipt,'postgres://other-host/fixture',true),'Recovery target identity differs');
    await rejected(cleanupFixtures(administrator,{...receipt,roles:[{...role,oid:role.oid+1000000}]},'postgres://localhost/fixture',true),'Recovery role OID changed');
    const preview=await cleanupFixtures(administrator,receipt,'postgres://localhost/fixture');expect(preview.roles).toEqual([name]);expect(preview.apply).toBe(false);
    expect((await db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[name])).length).toBe(1);
    await db.execute('CREATE TABLE unexpected_dependency(id integer)');await db.execute('GRANT SELECT ON unexpected_dependency TO '+quoteIdentifier(name));
    await rejected(cleanupFixtures(administrator,receipt,'postgres://localhost/fixture',true),'Unexpected external role dependency');
    await db.execute('REVOKE SELECT ON unexpected_dependency FROM '+quoteIdentifier(name));await db.execute('DROP TABLE unexpected_dependency');
    const schema='dovetail_recovery_schema_'+id;
    await administrator.transaction(async tx=>{
      await tx.execute('CREATE SCHEMA '+quoteIdentifier(schema)+' AUTHORIZATION '+quoteIdentifier(name));
      const [{oid}]=await tx.execute<{oid: number}>('SELECT oid FROM pg_namespace WHERE nspname=$1',[schema]);
      receipt.schemas.push({name:schema,oid,ownerOid:role.oid});
      await tx.execute('SET LOCAL ROLE '+quoteIdentifier(name));
      await tx.execute('CREATE TABLE '+quoteIdentifier(schema)+'.parent(id integer PRIMARY KEY)');
      await tx.execute('CREATE TABLE '+quoteIdentifier(schema)+'.child(id integer REFERENCES '+quoteIdentifier(schema)+'.parent(id))');
      await tx.execute('CREATE FUNCTION '+quoteIdentifier(schema)+'.fixture() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$');
      await tx.execute('ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC');
    });
    const result=await cleanupFixtures(administrator,receipt,'postgres://localhost/fixture',true);
    expect(result.schemas).toEqual([schema]);expect(result.roles).toEqual([name]);
    expect((await db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[name])).length).toBe(0);
    expect((await cleanupFixtures(administrator,receipt,'postgres://localhost/fixture',true)).absent).toEqual([name,schema]);
  }finally{await registry.drop(name);}
}
