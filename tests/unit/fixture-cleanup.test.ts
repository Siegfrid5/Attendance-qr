// These wrappers are confined to fixtures; production audit recipients stay fixed.
import {test,expect} from 'bun:test';
import type {Database,DatabaseTransaction,DatabaseOrm} from '../../core/lib/db.ts';
import {catalogPrivilegesSql,defaultPrivilegesSql} from '../../scripts/database-privileges.ts';
import {withAdditionalAuditRecipients} from '../helpers/privilege-audit.ts';
import {FixtureRoles,runWithCleanup} from '../helpers/fixture-roles.ts';
function recordingDatabase(){
  const calls: Array<{query: string;args?: unknown[]}>=[];
  const execute=<Row extends object>(query: string,args?: unknown[]): Promise<Row[]>=>{calls.push({query,args});return Promise.resolve([]);};
  // Only the SQL executor is exercised; ORM methods are deliberately absent.
  const tx: DatabaseTransaction={execute,db:{} as DatabaseOrm,nextCounter:async()=>17n};
  const db: Database={execute,nextCounter:tx.nextCounter,transaction:async callback=>callback(tx)};
  return {db,calls};
}
test('fixture audit recipients are additive and use bound parameters',async()=>{
  const {db,calls}=recordingDatabase(),extra='dovetail_recipient_fixture';
  const audit=withAdditionalAuditRecipients(db,[extra]);
  await audit.execute(catalogPrivilegesSql,['fixture']);await audit.execute(defaultPrivilegesSql);
  expect(calls[0].query).toContain("WHERE rolname IN ('anon','authenticated','service_role') OR rolname = ANY($2::text[])");
  expect(calls[0].args).toEqual(['fixture',[extra]]);
  expect(calls[1].query).toContain("WHERE rolname IN ('anon','authenticated','service_role') OR rolname = ANY($1::text[])");
  expect(calls[1].args).toEqual([[extra]]);
});
test('fixture audit wraps transactions but passes other SQL and counters unchanged',async()=>{
  const {db,calls}=recordingDatabase(),audit=withAdditionalAuditRecipients(db,['dovetail_recipient_fixture']);
  const args=[42];await audit.execute('SELECT $1',args);await audit.execute('SELECT 1');
  expect(calls[0]).toEqual({query:'SELECT $1',args});expect(calls[0].args).toBe(args);
  expect(calls[1]).toEqual({query:'SELECT 1',args:undefined});
  await audit.transaction(tx=>tx.execute(catalogPrivilegesSql,['fixture']));
  expect(calls[2].args).toEqual(['fixture',['dovetail_recipient_fixture']]);
  expect(await audit.transaction(tx=>tx.nextCounter('account'))).toBe(17n);
  expect(()=>withAdditionalAuditRecipients(db,['anon'])).toThrow('Invalid additional fixture recipients');
  expect(()=>audit.execute(catalogPrivilegesSql,[])).toThrow('Known privilege query parameter shape changed');
});
test('fixture role removal rejects a changed OID and never drops the replacement',async()=>{
  let oid=41;const queries: string[]=[];
  const execute=async <Row extends object>(query: string): Promise<Row[]>=>{
    queries.push(query);
    const rows=query.includes('AS administrator')?[{administrator:'owner'}]:query.includes('AS "creatorRole"')?[{creatorRole:'owner'}]:query.startsWith('SELECT oid')?[{oid}]:query.includes(' AS admin FROM pg_auth_members')?[{admin:false}]:query.includes(' AS "canCreate"')?[{canCreate:true,admin:true,canSet:true,inherits:false}]:[];
    // This SQL-only mock supplies just the rows requested by fixture provisioning.
    return rows as unknown as Row[];
  };
  const tx: DatabaseTransaction={execute,db:{} as DatabaseOrm,nextCounter:async()=>0n};
  const db: Database={execute,nextCounter:tx.nextCounter,transaction:async callback=>callback(tx)};
  const roles=new FixtureRoles(db);await roles.create(db,'dovetail_oid_fixture');oid=42;
  await expect(roles.drop('dovetail_oid_fixture')).rejects.toThrow('Fixture role identity changed');
  expect(queries.some(query=>query.startsWith('DROP ROLE'))).toBe(false);
  await expect(roles.drop('dovetail_unregistered')).rejects.toThrow('unregistered fixture role');
});
test('fixture cleanup returns success and reports all cleanup-only failures',async()=>{
  expect(await runWithCleanup(async()=>42,()=>[async()=>{}])).toBe(42);
  const first=new Error('first cleanup'),second=new Error('second cleanup');let finished=false;
  const error=await runWithCleanup(async()=>42,()=>[async()=>{throw first;},async()=>{throw second;},async()=>{finished=true;}]).then(()=>undefined,error=>error as AggregateError);
  expect(error).toBeInstanceOf(AggregateError);expect(error?.errors).toEqual([first,second]);expect(finished).toBe(true);
});

test('fixture provisioning preserves an automatic ADMIN grant instead of granting it back',async()=>{
  const queries: string[]=[];
  const execute=async <Row extends object>(query: string): Promise<Row[]>=>{
    queries.push(query);
    const rows=query.includes('AS administrator')?[{administrator:'owner'}]:query.includes('AS "creatorRole"')?[{creatorRole:'owner'}]:query.includes(' AS admin FROM pg_auth_members')?[{admin:true}]:query.startsWith('SELECT oid')?[{oid:41}]:query.includes(' AS "canCreate"')?[{canCreate:true,admin:true,canSet:true,inherits:false}]:[];
    return rows as unknown as Row[];
  };
  const tx: DatabaseTransaction={execute,db:{} as DatabaseOrm,nextCounter:async()=>0n};
  const db: Database={execute,nextCounter:tx.nextCounter,transaction:async callback=>callback(tx)};
  await new FixtureRoles(db).create(db,'dovetail_existing_admin');
  expect(queries.filter(query=>query.startsWith('GRANT'))).toEqual(['GRANT "dovetail_existing_admin" TO "owner" WITH INHERIT FALSE, SET TRUE']);
});
