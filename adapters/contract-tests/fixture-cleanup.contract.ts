// Shared physical-database checks for atomic provisioning and failure-safe cleanup.
import {expect} from 'bun:test';
import type {Database,DatabaseTransaction} from '../../core/lib/db.ts';
import {FixtureRoles,fixtureRoles,runWithCleanup} from '../../tests/helpers/fixture-roles.ts';
export async function runFixtureCleanupContract(db: Database): Promise<void> {
  const registry=fixtureRoles(db),id=crypto.randomUUID().replaceAll('-','');
  const aborted='dovetail_aborted_'+id,retained='dovetail_cleanup_'+id;
  const injected=new Error('Expected cleanup-authority grant failure');
  const admin=registry.administrator;
  const failing: Database={...admin,transaction:callback=>admin.transaction(tx=>{
    const wrapped: DatabaseTransaction={...tx,execute:<Row extends object>(sql: string,args?: unknown[])=>{
      if(sql.startsWith('GRANT "'+aborted+'"'))return Promise.reject(injected);
      return tx.execute<Row>(sql,args);
    }};
    return callback(wrapped);
  })};
  const failedRegistry=new FixtureRoles(failing);
  const provisioning=await failedRegistry.create(db,aborted).then(()=>undefined,error=>error as Error);
  expect(provisioning).toBeDefined();
  expect((await db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[aborted])).length).toBe(0);
  expect(failedRegistry.pending()).not.toContain(aborted);
  await registry.create(db,retained);
  const membership=await registry.administrator.execute<{admin_option: boolean;inherit_option: boolean;set_option: boolean}>(
    'SELECT bool_or(m.admin_option) AS admin_option,bool_or(m.inherit_option) AS inherit_option,bool_or(m.set_option) AS set_option FROM pg_auth_members m WHERE m.roleid=$1::regrole AND m.member=current_user::regrole',[retained]);
  expect(membership).toHaveLength(1);
  expect(membership[0]).toEqual({admin_option:true,inherit_option:false,set_option:true});
  const primary=new Error('Expected original fixture failure'),order: string[]=[];
  const combined=await runWithCleanup(async()=>{throw primary;},()=>[
    async()=>{order.push('failed cleanup');await db.execute('SELECT definitely_missing_fixture_column');},
    async()=>{order.push('role cleanup');await registry.drop(retained);},
    async()=>{order.push('remaining cleanup');},
  ]).then(()=>undefined,error=>error as AggregateError);
  expect(combined).toBeInstanceOf(AggregateError);
  expect(combined?.cause).toBe(primary);
  expect(combined?.errors[0]).toBe(primary);
  expect(combined?.errors).toHaveLength(2);
  expect(order).toEqual(['failed cleanup','role cleanup','remaining cleanup']);
  expect((await db.execute('SELECT 1 FROM pg_roles WHERE rolname=$1',[retained])).length).toBe(0);
  expect(registry.pending()).not.toContain(retained);
}
