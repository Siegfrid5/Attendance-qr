// Disposable creators and connections use explicit SET ROLE; cleanup does not inherit app grants.
import type { DatabaseAdapter, Database } from '../../core/lib/db.ts';
import { createPostgresAdapter } from '../../adapters/database/postgres.adapter.ts';
import {createReceipt,cleanupFixtures} from '../../scripts/database-admin.ts';
import { FixtureRoles, registerFixtureRoles, quoteIdentifier, runWithCleanup } from './fixture-roles.ts';
const identities = new WeakMap<Database, {role: string; schema: string}>();
function ownerConnection(base: DatabaseAdapter, role: string): DatabaseAdapter {
  const transaction: Database['transaction'] = operation => base.transaction(async tx => {
    await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role)); return operation(tx);
  });
  return {...base, transaction,
    // Catalog observation stays on the provisioning administrator.
    execute: (query, args) => query.includes('pg_stat_activity') ? base.execute(query, args) : transaction(tx => tx.execute(query, args)),
    nextCounter: name => transaction(tx => tx.nextCounter(name)),
  };
}
export function createFixtureConnection(database: Database, url: string, schema?: string): DatabaseAdapter {
  const identity = identities.get(database);
  if (!identity || (schema && schema !== identity.schema)) throw new Error('Independent connection requires its registered fixture owner/schema');
  return ownerConnection(createPostgresAdapter({url, schema: identity.schema}), identity.role);
}
export async function withPostgresSchema(url: string, prefix: string, callback: (db: DatabaseAdapter, schema: string) => Promise<void>) {
  const id = crypto.randomUUID().replaceAll('-', ''), schema = prefix + id, role = 'dovetail_owner_' + id;
  if (!/^dovetail_[a-z0-9_]+$/.test(schema)) throw new Error('Invalid fixture schema identifier');
  const admin = createPostgresAdapter({url}), base = createPostgresAdapter({url, schema});
  const journal = await createReceipt(admin, url, prefix);
  const roles = new FixtureRoles(admin, journal), db = ownerConnection(base, role);
  registerFixtureRoles(db, roles); identities.set(db, {role, schema});
  let createdSchema = false, createdRole = false;
  const asOwner = (query: string) => admin.transaction(async tx => {
    await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role)); return tx.execute(query);
  });
  return runWithCleanup(async () => {
    await roles.create(admin, role, 'NOLOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOINHERIT NOBYPASSRLS'); createdRole = true;
    await admin.transaction(async tx => {
      await tx.execute('CREATE SCHEMA ' + quoteIdentifier(schema) + ' AUTHORIZATION ' + quoteIdentifier(role));
      const [{oid,ownerOid}] = await tx.execute<{oid: number;ownerOid: number}>('SELECT oid,nspowner AS "ownerOid" FROM pg_namespace WHERE nspname=$1',[schema]);
      journal.schema({name:schema,oid,ownerOid});
    }); createdSchema = true;
    await callback(db, schema);
  }, () => [
    () => base.close(),
    async () => { if (createdSchema || createdRole) await cleanupFixtures(admin,journal.receipt,url,true); },
    ...roles.pending().filter(name => name !== role).map(name => () => roles.drop(name)),
    async () => { if (createdRole && (await admin.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).length) await asOwner('ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON ROUTINES TO PUBLIC'); },
    async () => { if (createdRole) await roles.drop(role); },
    async () => {
      const rolesLeft = await admin.execute('SELECT 1 FROM pg_roles WHERE oid=ANY($1::oid[])',[journal.receipt.roles.map(role=>role.oid)]);
      const schemasLeft = await admin.execute('SELECT 1 FROM pg_namespace WHERE oid=ANY($1::oid[])',[journal.receipt.schemas.map(schema=>schema.oid)]);
      if(!rolesLeft.length&&!schemasLeft.length)journal.complete();
    },
    () => admin.close(),
  ]);
}
