import {runOwnerMaintenanceContract,runNonSuperuserControlContract,runReceiptRecoveryContract} from '../../adapters/contract-tests/owner-control.contract.ts';
import {runFixtureCleanupContract} from '../../adapters/contract-tests/fixture-cleanup.contract.ts';
// Tier 2: non-owner roles exercise RLS and cannot disable guards or truncate.
import { test, expect } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { runDefaultCatalogContract,runProviderAuditContract,runGlobalDefaultRejectionContract } from '../../adapters/contract-tests/catalog-privileges.contract.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { runPrivilegeContract, runGrantHardeningContract } from '../../adapters/contract-tests/privileges.contract.ts';
test('restricted roles: privileges, IT protection, append-only logs and RLS',async()=>{
  const db=await createEmbeddedAdapter({schema:'dovetail_privileges'});
  try { await runPrivilegeContract(db); } finally { await db.close(); }
}, 30000);

test('privileged retention is bounded and restores append-only enforcement',async()=>{
  const db=await createEmbeddedAdapter();
  try {
    await applyMigrations(db);
    await db.execute("INSERT INTO logs(action,outcome,timestamp) VALUES ('old','success','2000-01-01Z'),('recent','success',now())");
    // A rollback restores both the rows and the trigger state.
    await expect(db.transaction(async tx=>{
      await tx.execute('ALTER TABLE logs DISABLE TRIGGER logs_append_only');
      await tx.execute("DELETE FROM logs WHERE timestamp < '2001-01-01Z'");
      throw new Error('interrupted maintenance');
    })).rejects.toThrow();
    expect((await db.execute('SELECT * FROM logs')).length).toBe(2);
    await expect(db.execute('DELETE FROM logs')).rejects.toThrow();
    await db.transaction(async tx=>{
      await tx.execute('ALTER TABLE logs DISABLE TRIGGER logs_append_only');
      await tx.execute("DELETE FROM logs WHERE timestamp < '2001-01-01Z'");
      await tx.execute('ALTER TABLE logs ENABLE TRIGGER logs_append_only');
      await tx.execute("INSERT INTO logs(action,outcome) VALUES ('retention','success')");
    });
    expect((await  (db.execute('SELECT action FROM logs ORDER BY id') as Promise<Array<{"action": string}>>)).map(row=>row.action)).toEqual(['recent','retention']);
    await expect(db.execute('DELETE FROM logs')).rejects.toThrow();
    await expect(db.execute('TRUNCATE logs')).rejects.toThrow();
  } finally {await db.close();}
}, 30000);

test('migration hardening: provider grants, ledger, inventory, rollback and runtime access',async()=>{
  const db=await createEmbeddedAdapter({schema:'dovetail_grants'});
  try {await runGrantHardeningContract(db);} finally {await db.close();}
},30000);

for(const [name,contract] of [['private defaults and exhaustive object inventory',runDefaultCatalogContract],['provider ACLs, columns, inheritance, drift and mutation',runProviderAuditContract],['global defaults rejection and transactional rollback',runGlobalDefaultRejectionContract]] as const){
  test('embedded privilege audit: '+name,async()=>{const db=await createEmbeddedAdapter({schema:'dovetail_catalog'});try{await contract(db);}finally{await db.close();}},30000);
}

test('embedded fixture cleanup: atomic roles, retained authority and original failure',async()=>{const db=await createEmbeddedAdapter({schema:'dovetail_cleanup'});try{await runFixtureCleanupContract(db);}finally{await db.close();}},30000);

for(const [name,contract] of [['owner schema editing and guarded maintenance',runOwnerMaintenanceContract],['non-superuser child cleanup after creator deletion',runNonSuperuserControlContract],['receipt preview, identity and dependency recovery',runReceiptRecoveryContract]] as const){
  test('embedded owner control: '+name,async()=>{const db=await createEmbeddedAdapter({schema:'dovetail_owner_control'});try{await contract(db);}finally{await db.close();}},30000);
}
