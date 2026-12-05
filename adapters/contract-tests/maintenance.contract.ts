// Shared host maintenance contract: privilege separation and mandatory preservation.
import {expect} from 'bun:test';
import {applyMigrations} from '../../scripts/migrate.ts';
import {cleanupSessions,retainLogs,databaseBudget} from '../../scripts/maintenance.ts';
import {withRuntimeDatabase} from '../../tests/helpers/runtime.ts';
import defaults from '../../dovetail.config.ts';
import {rejected} from './accounts.contract.ts';

export async function runMaintenanceContract(owner: import('../../core/lib/db.ts').Database){
  await applyMigrations(owner);
  await owner.execute("INSERT INTO logs(action,outcome,event_class,event_kind,timestamp) VALUES ('old_guest','success','limitable','guest_visit',clock_timestamp()-interval '40 days'),('old_guest','success','limitable','guest_visit',clock_timestamp()-interval '40 days'),('it_old','success','mandatory','it_action',clock_timestamp()-interval '400 days'),('legacy_old','success','mandatory','legacy',clock_timestamp()-interval '400 days'),('old_password','denied','limitable','password_failure',clock_timestamp()-interval '200 days')");
  await owner.execute("INSERT INTO sessions(id,actor_uid,role,idle_expires_at,absolute_expires_at) SELECT 'expired-'||n,'guest-'||n,'view-only',clock_timestamp()-interval '1 hour',clock_timestamp()-interval '30 minutes' FROM generate_series(1,3) n");
  await owner.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ('budget-it','budget-it','$argon2id$fixture','IT')");
  await owner.execute("INSERT INTO modules(id,name,route) VALUES ('budget','Budget','/budget')");
  await owner.execute("INSERT INTO posts(uid,creator_uid,module,data,data_type) VALUES ('budget-post','budget-it','budget','{}'::jsonb,'string')");
  await owner.execute("INSERT INTO versions(post_uid,actor_uid,snapshot) SELECT 'budget-post','budget-it',jsonb_build_object('data',repeat('x',1024)) FROM generate_series(1,25)");
  const budget=await databaseBudget(owner);
  expect(BigInt(budget.databaseBytes)).toBeGreaterThan(0n);expect(budget.tables.map(row=>row.name)).toHaveLength(9);
  expect(budget.candidates.map(row=>row.priority)).toEqual([1,1,1,1,1,1,2,3]);
  expect( (budget.candidates.find(row=>row.kind==='guest_visit') as NonNullable<ReturnType<typeof budget.candidates.find>>).count).toBe('2');
  expect( (budget.candidates.find(row=>row.type==='old_versions') as NonNullable<ReturnType<typeof budget.candidates.find>>).count).toBe('5');
  const tight=structuredClone(defaults);tight.limits.overrides={database:{softCapBytes:1}};
  expect((await databaseBudget(owner,{config:tight})).overBudget).toBe(true);
  expect((await databaseBudget(owner,{config:{...defaults,limits:{profile:'unbounded',overrides:{}}}})).utilization).toBeNull();
  const preview=await retainLogs(owner,{kind:'guest_visit'});expect(preview.eligible).toBe('2');expect(preview.deleted).toBe(0);
  await rejected(retainLogs(owner,{kind:'maintenance',apply:true}));
  const first=await retainLogs(owner,{kind:'guest_visit',apply:true,batchSize:1,actorUid:'operator-fixture'});
  expect(first.deleted).toBe(1);
  expect((await  (owner.execute("SELECT count(*)::integer AS count FROM logs WHERE event_class='mandatory' AND action IN ('it_old','legacy_old')") as Promise<Array<{"count": number}>>))[0].count).toBe(2);
  expect((await  (owner.execute("SELECT tgenabled FROM pg_trigger WHERE tgrelid='logs'::regclass AND tgname='logs_append_only'") as Promise<Array<{"tgenabled": string}>>))[0].tgenabled).toBe('O');

  await owner.execute("CREATE FUNCTION fixture_maintenance_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_kind='maintenance' THEN RAISE EXCEPTION 'fixture maintenance failure'; END IF; RETURN NEW; END $$");
  await owner.execute('CREATE TRIGGER fixture_maintenance_failure BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fixture_maintenance_failure()');
  try{
    await rejected(retainLogs(owner,{kind:'guest_visit',apply:true}));
    expect((await  (owner.execute("SELECT count(*)::integer AS count FROM logs WHERE event_kind='guest_visit'") as Promise<Array<{"count": number}>>))[0].count).toBe(1);
    expect((await  (owner.execute("SELECT tgenabled FROM pg_trigger WHERE tgrelid='logs'::regclass AND tgname='logs_append_only'") as Promise<Array<{"tgenabled": string}>>))[0].tgenabled).toBe('O');
    await rejected(cleanupSessions(owner,{apply:true,batchSize:1}));
    expect((await  (owner.execute('SELECT count(*)::integer AS count FROM sessions') as Promise<Array<{"count": number}>>))[0].count).toBe(3);
  }finally{await owner.execute('DROP TRIGGER fixture_maintenance_failure ON logs');await owner.execute('DROP FUNCTION fixture_maintenance_failure()');}
  expect((await cleanupSessions(owner)).eligible).toBe('3');
  expect((await cleanupSessions(owner,{apply:true,batchSize:1,actorUid:'operator-fixture'})).deleted).toBe(1);
  expect((await  (owner.execute("SELECT count(*)::integer AS count FROM logs WHERE event_kind='maintenance'") as Promise<Array<{"count": number}>>))[0].count).toBe(2);
  await withRuntimeDatabase(owner,async runtime=>{
    await rejected(retainLogs(runtime,{kind:'guest_visit',apply:true}));
    await rejected(runtime.execute("DELETE FROM logs WHERE event_class='mandatory'"));
    await runtime.execute("INSERT INTO logs(action,outcome) VALUES ('append_still_works','success')");
    await rejected(runtime.execute("INSERT INTO logs(action,outcome,event_class,event_kind) VALUES ('downgrade','success','limitable','account_mutation')"));
  });
}
