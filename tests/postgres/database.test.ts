import {runOwnerMaintenanceContract,runNonSuperuserControlContract,runReceiptRecoveryContract} from '../../adapters/contract-tests/owner-control.contract.ts';
import {runFixtureCleanupContract} from '../../adapters/contract-tests/fixture-cleanup.contract.ts';
// Tier 3: independent connections to any dedicated Postgres test database.
import {postgresTestTimeout} from '../helpers/runtime.ts';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import { test, expect } from 'bun:test';
import { runDefaultCatalogContract,runProviderAuditContract,runGlobalDefaultRejectionContract } from '../../adapters/contract-tests/catalog-privileges.contract.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { runDatabaseContract } from '../../adapters/contract-tests/database.contract.ts';
import { runPrivilegeContract, runGrantHardeningContract } from '../../adapters/contract-tests/privileges.contract.ts';
import { createUidGenerator } from '../../core/uid/generator.ts';
import uidConfig from '../../config/uid.config.ts';
const url =  (process.env.TEST_DATABASE_URL as string);
const ci = process.env.CI === 'true' || process.env.CI === '1';
if (!url && ci) throw new Error('CI REQUIRES TEST_DATABASE_URL: real Postgres tests cannot be skipped.');
if (!url) console.warn('\n*** REAL POSTGRES TESTS SKIPPED: TEST_DATABASE_URL is unset. Multi-connection concurrency is NOT verified. CI requires this tier. ***\n');
const integration = url ? test : test.skip;

async function isolated(callback: (db: import('../../core/lib/db.ts').DatabaseAdapter, schema: string) => Promise<void>) {
  return withPostgresSchema(url,'dovetail_test_',callback);
}
integration('real Postgres: shared database contract', async()=>isolated(runDatabaseContract), postgresTestTimeout);
integration('real Postgres: restricted roles, IT protection, append-only logs and RLS', async()=>isolated(runPrivilegeContract), postgresTestTimeout);
integration('real Postgres: atomic allocation across connections and persistence', async()=>isolated(async(db,schema)=>{
  await applyMigrations(db);
  const connections = Array.from({length:8},()=>createFixtureConnection(db,url,schema));
  try {
    const generators = connections.map(counter=>createUidGenerator({counter,config:uidConfig,now:()=>new Date('2026-09-01T00:00:00Z')}));
    const identities = await Promise.all(Array.from({length:200},(_,i)=>generators[i%8].account('member')));
    expect(new Set(identities).size).toBe(200);
    expect(identities.every(value=>/^003-2026-09-\d{4}$/.test(value))).toBe(true);
    const values = identities.map(value=>BigInt( (value.split('-').at(-1) as string)));
    expect(values.reduce((a,b)=>a>b?a:b)).toBe(200n);
    const [guest,post] = await Promise.all([db.nextCounter('guest'),db.nextCounter('post')]);
    expect(guest).toBe(1n); expect(post).toBe(1n);
  } finally { await Promise.all(connections.map(connection=>connection.close())); }
  const reopened = createFixtureConnection(db,url,schema);
  try { expect(await reopened.nextCounter('account')).toBe(201n); } finally { await reopened.close(); }
}), postgresTestTimeout);

integration('real Postgres: migration grant hardening and preserved runtime access',async()=>isolated(runGrantHardeningContract),postgresTestTimeout);

for(const [name,contract] of [['private defaults and exhaustive object inventory',runDefaultCatalogContract],['provider ACLs, columns, inheritance, drift and mutation',runProviderAuditContract],['global defaults rejection and transactional rollback',runGlobalDefaultRejectionContract]] as const){
  integration('real privilege audit: '+name,()=>isolated(contract),postgresTestTimeout);
}

integration('real fixture cleanup: atomic roles, retained authority and original failure',()=>isolated(runFixtureCleanupContract),postgresTestTimeout);

for(const [name,contract] of [['owner schema editing and guarded maintenance',runOwnerMaintenanceContract],['non-superuser child cleanup after creator deletion',runNonSuperuserControlContract],['receipt preview, identity and dependency recovery',runReceiptRecoveryContract]] as const){
  integration('real owner control: '+name,()=>isolated(contract),postgresTestTimeout);
}
