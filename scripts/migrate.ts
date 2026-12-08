// Host-side migration runner. Never use DATABASE_URL as a fallback.
import type { Database, SqlExecutor } from '../core/lib/db.ts';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readMigrationFiles } from '../core/lib/db.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { assertPrivateDefaults, catalogObjectsSql, catalogPrivilegesSql } from './database-privileges.ts';
import type { CatalogObject, PrivilegeExposure } from './database-privileges.ts';
export const migrationsFolder = fileURLToPath(new URL('../db/migrations/', import.meta.url));
export const feedingMutableTables = Object.freeze(['feeding_programs','feeding_officers','feeding_devices','feeding_assignments','feeding_remembered','feeding_foods']);
export const feedingInsertOnlyTables = Object.freeze(['feeding_meals','feeding_participants','feeding_enrollments','feeding_device_sessions','feeding_events','feeding_reviews','feeding_changes']);
// Explicit ownership boundary: extend this inventory whenever migrations add objects.
export const dovetailObjects = Object.freeze({
  tables: Object.freeze(['accounts', 'posts', 'versions', 'modules', 'sessions', 'logs', 'uid_counter', 'storage_objects', 'rate_windows', 'overwatch_policy', '_dovetail_migrations', ...feedingMutableTables, ...feedingInsertOnlyTables]),
  sequences: Object.freeze(['logs_id_seq', 'versions_id_seq', 'feeding_public_ids']),
  functions: Object.freeze(['protect_it_account', 'reject_truncate', 'reject_log_mutation', 'protect_counter', 'bind_session_authority', 'protect_overwatch_policy', 'overwatch_runtime_duty', 'stamp_audit_source']),
  views: Object.freeze([] as string[]),
  procedures: Object.freeze([] as string[]),
});

async function hardenDovetailGrants(tx: SqlExecutor) {
  const groups = Object.entries(dovetailObjects).map(([kind, names]) => {
    if (!names.length) return '';
    const values=names.map(name=>"'"+name.replaceAll("'","''")+"'").join(',');
    if(kind==='functions'||kind==='procedures')return `FOREACH object_name IN ARRAY ARRAY[${values}] LOOP
      object_identity := CASE WHEN position('(' IN object_name)>0 THEN object_name ELSE object_name||'()' END;
      object_oid := to_regprocedure(format('%I.%s',schema_name,object_identity));
      SELECT format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))
        INTO object_identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.oid=object_oid;
      IF object_identity IS NULL THEN RAISE EXCEPTION 'Missing Dovetail routine: %',object_name; END IF;
      EXECUTE format('REVOKE ALL ON ${kind==='procedures'?'PROCEDURE':'FUNCTION'} %s FROM %s',object_identity,recipient);
    END LOOP;`;
    const columnRepair=kind==='sequences'?'':`SELECT string_agg(quote_ident(attname),', ' ORDER BY attnum) INTO column_names
        FROM pg_attribute WHERE attrelid=to_regclass(format('%I.%I',schema_name,object_name)) AND attnum>0 AND NOT attisdropped;
      IF column_names IS NOT NULL THEN
        EXECUTE format('REVOKE ALL (%s) ON TABLE %I.%I FROM %s',column_names,schema_name,object_name,recipient);
      END IF;`;
    return `FOREACH object_name IN ARRAY ARRAY[${values}] LOOP
      EXECUTE format('REVOKE ALL ON ${kind==='sequences'?'SEQUENCE':'TABLE'} %I.%I FROM %s',schema_name,object_name,recipient);
      ${columnRepair}
    END LOOP;`;
  }).join('\n');
  await tx.execute(`DO $$ -- Dovetail object grants: repeated on every migration invocation.
    DECLARE schema_name text := current_schema(); role_name text; recipient text; object_name text;
      column_names text; object_identity text; object_oid oid;
    BEGIN
      FOREACH role_name IN ARRAY ARRAY['PUBLIC', 'anon', 'authenticated', 'service_role'] LOOP
        IF role_name = 'PUBLIC' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
          recipient := CASE WHEN role_name = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(role_name) END;
          ${groups}
        END IF;
      END LOOP;
    END $$`);
}

export async function applyMigrations(adapter: MigrationDatabase) {
  const migrations = readMigrationFiles({ migrationsFolder });
  await adapter.transaction(async tx => {
    // Serializes migration runners on direct Postgres; PGlite also supports this.
    await tx.execute("SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('dovetail migrations'))");
    await tx.execute('CREATE TABLE IF NOT EXISTS _dovetail_migrations (hash text PRIMARY KEY, created_at bigint NOT NULL UNIQUE)');
    const existing = await  (tx.execute('SELECT hash, created_at::text AS created_at FROM _dovetail_migrations ORDER BY created_at') as Promise<MigrationLedgerRow[]>);
    for (const row of existing) {
      const expected = migrations.find(migration => String(migration.folderMillis) === row.created_at);
      if (!expected || expected.hash !== row.hash) throw new ConfigurationError('Applied migration differs from checked-in history');
    }
    for (const migration of migrations) {
      if (existing.some(row => row.hash === migration.hash)) continue;
      for (const statement of migration.sql) if (statement.trim()) await tx.execute(statement);
      await tx.execute('INSERT INTO _dovetail_migrations(hash, created_at) VALUES ($1, $2)', [migration.hash, String(migration.folderMillis)]);
    }
    const [{schema,owner}]=await tx.execute<{schema: string;owner: number}>('SELECT current_schema() AS schema,current_user::regrole::oid AS owner');
    const objects=await tx.execute<CatalogObject>(catalogObjectsSql,[schema]);
    const expected=new Set(Object.entries(dovetailObjects).flatMap(([kind,names])=>names.map(name=>kind+':'+((kind==='functions'||kind==='procedures')&&!name.includes('(')?name+'()':name))));
    const mismatched=objects.filter(object=>expected.has(object.kind+':'+object.name)&&object.owner!==owner);
    if(mismatched.length)throw new ConfigurationError('Dovetail ownership mismatch for migration owner: '+mismatched.map(object=>object.identity).join(', '));
    await hardenDovetailGrants(tx);
    await assertPrivateDefaults(tx);
    const identities=new Set(objects.filter(object=>expected.has(object.kind+':'+object.name)).map(object=>object.identity));
    const exposed=(await tx.execute<PrivilegeExposure>(catalogPrivilegesSql,[schema])).filter(row=>identities.has(row.identity));
    if(exposed.length)throw new ConfigurationError('Forbidden inherited/remaining Dovetail privileges: '+exposed.map(row=>row.identity+' '+row.role+' '+row.privilege_type).join(', '));
  });
}

export async function migrateFromEnvironment(env: MigrationEnvironment = process.env) {
  if (!env.DATABASE_URL_DIRECT) throw new ConfigurationError('DATABASE_URL_DIRECT is required for migrations (never the transaction-pooler URL)');
  const adapter = createPostgresAdapter({ url: env.DATABASE_URL_DIRECT, schema: env.DOVETAIL_DATABASE_SCHEMA ?? 'public' });
  try { await applyMigrations(adapter); } finally { await adapter.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await migrateFromEnvironment();
  console.log('Dovetail migrations applied using DATABASE_URL_DIRECT.');
}

export interface MigrationLedgerRow { hash: string; created_at: string; }
export type MigrationDatabase = Pick<Database, 'transaction'>;
export type MigrationEnvironment = Record<string, string | undefined>;
