// Shared restricted-role assertions; SET LOCAL avoids leaking identity across pooled transactions.
import { expect } from 'bun:test';
import { applyMigrations, dovetailObjects } from '../../scripts/migrate.ts';
import {fixtureRoles} from '../../tests/helpers/fixture-roles.ts';
import { grantCreatedTestRole } from '../../tests/helpers/runtime.ts';

async function rejected(promise: Promise<unknown>) {
  const error = await promise.then(() => undefined, cause => cause);
  expect(error).toBeInstanceOf(Error);
}

export async function runPrivilegeContract(db: import('../../core/lib/db.ts').Database) {
  await applyMigrations(db);
  const [{ schema }] = await  (db.execute('SELECT current_schema() AS schema') as Promise<Array<{"schema": string}>>);
  if (!/^[a-z][a-z0-9_]*$/.test(schema) || schema === 'public') throw new Error('Privilege tests require an isolated schema');
  const anonymous = 'dovetail_probe_' + crypto.randomUUID().replaceAll('-', '');
  const existing = await  (db.execute("SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolbypassrls FROM pg_roles WHERE rolname='dovetail_runtime'") as Promise<Array<{"rolsuper": boolean; "rolcreatedb": boolean; "rolcreaterole": boolean; "rolinherit": boolean; "rolbypassrls": boolean}>>);
  let createdRuntime = false, createdAnonymous = false;

  const asRole = (role: string, query: string, parameters: unknown[] = []) => db.transaction(async tx => {
    await tx.execute(`SET LOCAL ROLE "${role}"`);
    return tx.execute(query, parameters);
  });
  try {
    if (!existing.length) {
      await fixtureRoles(db).create(db,'dovetail_runtime','NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
      createdRuntime = true;
      await grantCreatedTestRole(db, 'dovetail_runtime');
    } else {
      // Never alter or remove a pre-existing cluster role; reject elevated test provisioning.
      expect(Object.values(existing[0]).every(value => value === false)).toBe(true);
    }
    await fixtureRoles(db).create(db,anonymous,'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
    createdAnonymous = true;
    await grantCreatedTestRole(db, anonymous);
    await db.execute(`GRANT USAGE ON SCHEMA "${schema}" TO dovetail_runtime, "${anonymous}"`);
    await db.execute('GRANT SELECT, INSERT, UPDATE, DELETE ON accounts,posts,versions,modules,sessions TO dovetail_runtime');
    await db.execute('GRANT SELECT, INSERT ON logs TO dovetail_runtime');
    await db.execute('GRANT SELECT, UPDATE ON uid_counter TO dovetail_runtime');
    await db.execute('GRANT SELECT ON overwatch_policy TO dovetail_runtime');
    await db.execute('GRANT EXECUTE ON FUNCTION overwatch_runtime_duty() TO dovetail_runtime');
    await db.execute(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${schema}" TO dovetail_runtime`);
    await db.execute(`GRANT SELECT ON logs TO "${anonymous}"`);
    await db.execute(`GRANT SELECT ON overwatch_policy TO "${anonymous}"`);
    await db.execute(`GRANT EXECUTE ON FUNCTION overwatch_runtime_duty() TO "${anonymous}"`);

    const runtime = (query: string, parameters?: unknown[]) => asRole('dovetail_runtime', query, parameters);
    expect((await runtime('SELECT current_user AS role'))[0].role).toBe('dovetail_runtime');
    const attributes = await runtime('SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    expect(Object.values(attributes[0]).every(value => value === false)).toBe(true);
    expect((await runtime("UPDATE uid_counter SET value=value+1 WHERE name='account' RETURNING value::text AS value"))[0].value).toBe('1');
    await runtime("INSERT INTO accounts(uid,username,password_hash,role) VALUES ('001-2026-09-0001','it','$argon2id$fixture','IT')");
    await runtime("INSERT INTO logs(actor_uid,action,outcome) VALUES ('001-2026-09-0001','created','success')");
    expect((await runtime('SELECT * FROM logs')).length).toBe(1);
    for (const query of [
      'CREATE TABLE forbidden_table(id integer)', 'CREATE SCHEMA forbidden_schema',
      'DROP TABLE logs', 'ALTER TABLE accounts DISABLE ROW LEVEL SECURITY',
      'ALTER TABLE logs DISABLE TRIGGER logs_append_only',
      'TRUNCATE accounts CASCADE', 'TRUNCATE logs', 'TRUNCATE uid_counter',
      'DELETE FROM logs', "UPDATE logs SET action='changed'",
      "DELETE FROM accounts WHERE role='IT'", "UPDATE accounts SET role='admin' WHERE role='IT'",
      "UPDATE accounts SET status='suspended' WHERE role='IT'", "UPDATE accounts SET status='deleted' WHERE role='IT'",
      "UPDATE accounts SET uid='changed' WHERE role='IT'",
      "INSERT INTO accounts(uid,username,password_hash,role) VALUES ('duplicate','duplicate','$argon2id$fixture','IT')",
    ]) await rejected(runtime(query));
    expect((await runtime('SELECT role,status,uid FROM accounts'))[0]).toEqual({ role: 'IT', status: 'active', uid: '001-2026-09-0001' });
    expect((await runtime('SELECT action FROM logs'))[0].action).toBe('created');
    expect(await asRole(anonymous, 'SELECT * FROM logs')).toEqual([]);
    await rejected(asRole(anonymous, "INSERT INTO logs(action,outcome) VALUES ('fake','success')"));
  } finally {
    // Revoke only privileges on this test's schema; never DROP OWNED across the cluster.
    for (const role of ['dovetail_runtime', ...(createdAnonymous ? [anonymous] : [])]) {
      if (role === 'dovetail_runtime' && !createdRuntime && !existing.length) continue;
      await db.execute(`REVOKE ALL ON ALL TABLES IN SCHEMA "${schema}" FROM "${role}"`);
      await db.execute(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${schema}" FROM "${role}"`);
      await db.execute(`REVOKE ALL ON ALL ROUTINES IN SCHEMA "${schema}" FROM "${role}"`);
      await db.execute(`REVOKE ALL ON SCHEMA "${schema}" FROM "${role}"`);
    }
    if (createdAnonymous) await fixtureRoles(db).drop(anonymous);
    if (createdRuntime) await fixtureRoles(db).drop('dovetail_runtime');
  }
}

// Simulate Supabase defaults without changing defaults or grants outside the test schema.

export async function runGrantHardeningContract(db: import('../../core/lib/db.ts').Database) {
  const [{schema}] = await  (db.execute('SELECT current_schema() AS schema') as Promise<Array<{"schema": string}>>);
  if (!/^dovetail_[a-z0-9_]+$/.test(schema)) throw new Error('Grant tests require an isolated Dovetail schema');
  const created = [];
  const recipients = 'PUBLIC, anon, authenticated, service_role';

  const grantDefaults = (kind: string) => db.execute(`ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}" GRANT ALL ON ${kind} TO ${recipients}`);
  const defaults = () => db.execute(`SELECT defaclrole::text,defaclobjtype,defaclacl::text FROM pg_default_acl WHERE defaclnamespace=$1::regnamespace ORDER BY defaclrole,defaclobjtype`, [schema]);
  const exposed = () =>  (db.execute(`
    SELECT count(*)::integer AS count FROM (
      SELECT acl.grantee FROM pg_class c
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END::"char",c.relowner))) acl
      WHERE c.relnamespace=$1::regnamespace AND c.relname=ANY($2::text[])
      UNION ALL
      SELECT acl.grantee FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
      WHERE p.pronamespace=$1::regnamespace AND p.proname=ANY($3::text[])
    ) grants WHERE grantee=0 OR grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role'))`,
    [schema, [...dovetailObjects.tables,...dovetailObjects.sequences], dovetailObjects.functions]) as Promise<Array<{"count": number}>>);
  try {
    for (const role of ['anon','authenticated','service_role']) {
      if (!(await  (db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[role]) as Promise<Array<{"1": string}>>)).length) {
        await fixtureRoles(db).create(db,role);
        created.push(role);
      }
    }
    for (const kind of ['TABLES','SEQUENCES','FUNCTIONS']) await grantDefaults(kind);
    await db.execute('CREATE TABLE unrelated_table(id integer)');
    await db.execute('CREATE SEQUENCE unrelated_sequence');
    await db.execute('CREATE FUNCTION unrelated_function() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$');
    const initialDefaults = await defaults();
    // A failure after hardening must also roll back newly applied migrations/ledger.

    const failing: Pick<import('../../core/lib/db.ts').Database, 'transaction'> = {transaction: callback => db.transaction(tx => callback({...tx, execute:  async <Row extends object>(sql: string,args?: unknown[]): Promise<Row[]> => {
      const rows = await tx.execute(sql,args);
      if (sql.includes('-- Dovetail object grants:')) throw new Error('hardening rollback fixture');
      return  (rows as Row[]);
    }}))};
    await rejected(applyMigrations(failing));
    expect((await  (db.execute("SELECT to_regclass('_dovetail_migrations') AS ledger") as Promise<Array<{"ledger": unknown}>>))[0].ledger).toBeNull();
    expect(await defaults()).toEqual(initialDefaults);
    await applyMigrations(db);
    const before = await defaults();
    expect((await exposed())[0].count).toBe(0);
    const objects = await  (db.execute(`
      SELECT CASE WHEN relkind='S' THEN 'sequences' ELSE 'tables' END AS kind,relname AS name
      FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind IN ('r','S')
      UNION ALL SELECT 'functions',proname FROM pg_proc WHERE pronamespace=$1::regnamespace`, [schema]) as Promise<Array<{"kind": unknown; "name": string}>>);
    for (const [kind,names] of Object.entries(dovetailObjects))
      expect(objects.filter(row => row.kind===kind && !row.name.startsWith('unrelated_')).map(row=>row.name).sort()).toEqual([...names].sort());
    // Reintroduce grants, including on the ledger and trigger functions, then repair.
    for (const kind of ['TABLES','SEQUENCES','FUNCTIONS'])
      await db.execute(`GRANT ALL ON ALL ${kind} IN SCHEMA "${schema}" TO ${recipients}`);
    expect((await exposed())[0].count).toBeGreaterThan(0);
    const ledger = await db.execute('SELECT hash,created_at::text FROM _dovetail_migrations ORDER BY created_at');
    await applyMigrations(db);
    expect((await exposed())[0].count).toBe(0);
    expect(await db.execute('SELECT hash,created_at::text FROM _dovetail_migrations ORDER BY created_at')).toEqual(ledger);
    expect(await defaults()).toEqual(before);
    for (const role of ['anon','authenticated','service_role']) {
      const [permissions] = await  (db.execute(`SELECT
        has_table_privilege($1,'unrelated_table','SELECT') AS table_read,
        has_sequence_privilege($1,'unrelated_sequence','USAGE') AS sequence_use,
        has_function_privilege($1,'unrelated_function()','EXECUTE') AS function_execute`,[role]) as Promise<Array<{"table_read": boolean; "sequence_use": boolean; "function_execute": boolean}>>);
      expect(permissions).toEqual({table_read:true,sequence_use:true,function_execute:true});
    }
    const {withRuntimeDatabase} = await import('../../tests/helpers/runtime.ts');
    await withRuntimeDatabase(db, async runtime => {
      expect(await runtime.nextCounter('account')).toBe(1n);
      await applyMigrations(db); // Hardening preserves explicitly provisioned runtime grants.
      expect(await runtime.nextCounter('account')).toBe(2n);
      await runtime.execute("INSERT INTO logs(action,outcome) VALUES ('hardening_runtime','success')");
      expect((await  (runtime.execute('SELECT action FROM logs') as Promise<Array<{"action": string}>>))[0].action).toBe('hardening_runtime');
      await rejected(runtime.execute('SELECT * FROM _dovetail_migrations'));
      await rejected(runtime.execute('DELETE FROM logs'));
    });
  } finally {
    for (const role of created) {
      for (const kind of ['TABLES','SEQUENCES','FUNCTIONS']) {
        await db.execute(`REVOKE ALL ON ALL ${kind} IN SCHEMA "${schema}" FROM "${role}"`);
        await db.execute(`ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}" REVOKE ALL ON ${kind} FROM "${role}"`);
      }
      await fixtureRoles(db).drop(role);
    }
  }
}
