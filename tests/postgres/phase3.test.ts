// Tier 3: independent connections prove snapshot visibility, overlap and bounded maintenance.
import type { CapturedOutcome } from '../helpers/runtime.ts';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import {postgresTestTimeout} from '../helpers/runtime.ts';
import {test,expect} from 'bun:test';
import {runSessionsContract,sessionFixture} from '../../adapters/contract-tests/sessions.contract.ts';
import {runMaintenanceContract} from '../../adapters/contract-tests/maintenance.contract.ts';
import {createSessionManager,ACCOUNT_LOCK} from '../../core/session/session-manager.ts';
import {retainLogs} from '../../scripts/maintenance.ts';
import {applyMigrations} from '../../scripts/migrate.ts';
import {SessionError} from '../../core/errors/index.ts';
import {rejected,IT_UID} from '../../adapters/contract-tests/accounts.contract.ts';
const url= (process.env.TEST_DATABASE_URL as string);
if(!url&&(process.env.CI==='true'||process.env.CI==='1'))throw new Error('CI REQUIRES TEST_DATABASE_URL');
const integration=url?test:test.skip;

async function isolated(callback: (db: import('../../core/lib/db.ts').DatabaseAdapter, connections: import('../../core/lib/db.ts').DatabaseAdapter[]) => Promise<void>){
  return withPostgresSchema(url,'dovetail_phase3_',async(db,schema)=>{
    const connections=Array.from({length:4},()=>createFixtureConnection(db,url,schema));
    try{await callback(db,connections);}finally{await Promise.all(connections.map(connection=>connection.close()));}
  });
}
const deferred=()=>{ let resolve;const promise= (new Promise(done=>resolve=done) as Promise<void>);return  ( ({promise,resolve} as unknown) as {promise: Promise<void>, resolve: () => void});};

async function within<T>(promise: Promise<T>,ms: number=postgresTestTimeout > 30000 ? 15000 : 3000): Promise<T>{ let timer;try{return await Promise.race([promise, (new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Expected independent-connection progress')),ms)}) as Promise<never>)]);}finally{clearTimeout(timer);}}

async function waiting(owner: import('../../core/lib/db.ts').Database,pid: number){
  const deadline=Date.now()+(postgresTestTimeout > 30000 ? 15000 : 4000);
  while(Date.now()<deadline){
    if((await  (owner.execute("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock'",[pid]) as Promise<Array<{"count": number}>>))[0].count)return;
    await Bun.sleep(15);
  }
  throw new Error('Expected a guarded write waiting on a row lock');
}

function causeCode(error: unknown){for(let value= (error as {cause?: unknown; code?: string} | undefined);value;value= (value.cause as typeof value))if(value.code)return value.code;}
integration('real sessions: shared restricted-role lifecycle and silent failures',()=>isolated(runSessionsContract),postgresTestTimeout);
integration('real maintenance: shared retention, budgets and rollback',()=>isolated(runMaintenanceContract),postgresTestTimeout);

integration('real sessions: validation bypasses held advisory and account/session row locks',()=>isolated((owner,connections)=>sessionFixture(owner,async({wrap,config,member,hash})=>{
  const managers=connections.map(connection=>createSessionManager({database:wrap(connection),config}));
  const issued=await managers[0].issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
  for(const query of [ACCOUNT_LOCK,"SELECT uid FROM accounts WHERE uid=$1 FOR UPDATE","SELECT id FROM sessions WHERE id=$1 FOR UPDATE"]){
    const acquired=deferred(),release=deferred();
    const holder=wrap(connections[0]).transaction(async tx=>{
      await tx.execute(query,query===ACCOUNT_LOCK?[]:[query.includes('accounts')?member.uid:issued.session.id]);acquired.resolve();await release.promise;
    });
    try{await acquired.promise;expect((await within(managers[1].validate(issued.token))).actor.uid).toBe(member.uid);}
    finally{release.resolve();await holder;}
  }
})),postgresTestTimeout);

integration('real sessions: fresh validations of the same session overlap',()=>isolated((owner,connections)=>sessionFixture(owner,async({wrap,config,member,hash})=>{
  const issued=await createSessionManager({database:wrap(connections[0]),config}).issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
  const reached=[deferred(),deferred()],release=deferred();
  const requests=connections.slice(1,3).map((connection,index)=>{
    const db=wrap(connection);

    const execute=<Row extends object>(sql: string,args?: unknown[]): Promise<Row[]>=>db.transaction(async tx=>{
      const rows=await tx.execute(sql,args);
      if(sql.includes('FROM sessions s LEFT JOIN accounts')){reached[index].resolve();await release.promise;}
      return  (rows as Row[]);
    });
    return createSessionManager({database:{...db,execute},config}).validate(issued.token);
  });
  try{await within(Promise.all(reached.map(gate=>gate.promise)));}
  finally{release.resolve();}
  expect((await Promise.all(requests)).map(result=>result.actor.uid)).toEqual([member.uid,member.uid]);
})),postgresTestTimeout);

integration('real sessions: committed state is visible and due touches recheck suspension',()=>isolated((owner,connections)=>sessionFixture(owner,async({wrap,config,member,hash})=>{
  const manager=createSessionManager({database:wrap(connections[1]),config});
  const issued=await manager.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
  await owner.execute("UPDATE sessions SET last_seen_at=clock_timestamp()-interval '61 seconds' WHERE id=$1",[issued.session.id]);
  const before=(await  (owner.execute('SELECT last_seen_at FROM sessions WHERE id=$1',[issued.session.id]) as Promise<Array<{"last_seen_at": Date | string | null}>>))[0].last_seen_at;
  const acquired=deferred(),release=deferred();
  const holder=wrap(connections[0]).transaction(async tx=>{
    await tx.execute("UPDATE accounts SET status='suspended' WHERE uid=$1",[member.uid]);acquired.resolve();await release.promise;
  });
  let validation;
  try{
    await acquired.promise;const [{pid}]=await  (connections[1].execute('SELECT pg_backend_pid() AS pid') as Promise<Array<{"pid": number}>>);
    validation=manager.validate(issued.token).then(value=>( ({value} as CapturedOutcome<typeof value>)),error=>({error}));
    await waiting(owner,pid);
  }finally{release.resolve();await holder;}
  expect((await validation).error).toBeInstanceOf(SessionError);
  expect((await  (owner.execute('SELECT last_seen_at FROM sessions WHERE id=$1',[issued.session.id]) as Promise<Array<{"last_seen_at": Date | string | null}>>))[0].last_seen_at).toEqual(before);
  await rejected(manager.validate(issued.token),SessionError);
  await owner.execute("UPDATE accounts SET status='active',role='admin' WHERE uid=$1",[member.uid]);
  await rejected(manager.validate(issued.token),SessionError);
  await owner.execute("UPDATE accounts SET role='member' WHERE uid=$1",[member.uid]);
  expect((await manager.validate(issued.token)).actor.role).toBe('member');
  await manager.revoke(issued.token);await rejected(manager.validate(issued.token),SessionError);
})),postgresTestTimeout);

integration('real sessions: due touch cannot revive a concurrently revoked session',()=>isolated((owner,connections)=>sessionFixture(owner,async({wrap,config,member,hash})=>{
  const manager=createSessionManager({database:wrap(connections[1]),config});
  const issued=await manager.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
  await owner.execute("UPDATE sessions SET last_seen_at=clock_timestamp()-interval '61 seconds' WHERE id=$1",[issued.session.id]);
  const before=(await  (owner.execute('SELECT last_seen_at FROM sessions WHERE id=$1',[issued.session.id]) as Promise<Array<{"last_seen_at": Date | string | null}>>))[0].last_seen_at;
  const acquired=deferred(),release=deferred();
  const holder=wrap(connections[0]).transaction(async tx=>{
    await tx.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE id=$1',[issued.session.id]);acquired.resolve();await release.promise;
  });
  let validation;
  try{
    await acquired.promise;const [{pid}]=await  (connections[1].execute('SELECT pg_backend_pid() AS pid') as Promise<Array<{"pid": number}>>);
    validation=manager.validate(issued.token).then(value=>( ({value} as CapturedOutcome<typeof value>)),error=>({error}));
    await waiting(owner,pid);
  }finally{release.resolve();await holder;}
  expect((await validation).error).toBeInstanceOf(SessionError);
  expect((await  (owner.execute('SELECT last_seen_at FROM sessions WHERE id=$1',[issued.session.id]) as Promise<Array<{"last_seen_at": Date | string | null}>>))[0].last_seen_at).toEqual(before);
})),postgresTestTimeout);

integration('real sessions: concurrent guest cap, counter persistence and password-reset issuance race',()=>isolated((owner,connections)=>sessionFixture(owner,async({wrap,config,member,hash,accounts})=>{
  const managers=connections.map(connection=>createSessionManager({database:wrap(connection),config}));
  const results=await Promise.all(Array.from({length:12},(_,i)=>managers[i%4].issueGuest()));
  expect(results.filter(row=>row.kind==='session')).toHaveLength(2);
  expect(results.filter(row=>row.kind==='anonymous')).toHaveLength(10);
  expect((await  (owner.execute("SELECT value::text AS value FROM uid_counter WHERE name='guest'") as Promise<Array<{"value": string}>>))[0].value).toBe('2');
  const reopened=createFixtureConnection(owner,url);
  try{
    const tracked= (results.find(row=>row.kind==='session') as import('../../core/session/session-manager.ts').IssuedSession);
    expect((await createSessionManager({database:wrap(reopened),config}).validate(tracked.token)).actor.uid).toBe(tracked.actor.uid);
  }finally{await reopened.close();}
  const acquired=deferred(),release=deferred();
  const gate=connections[0].transaction(async tx=>{await tx.execute(ACCOUNT_LOCK);acquired.resolve();await release.promise;});
  let reset,issuance;
  try{
    await acquired.promise;
    const [{pid:ownerPid}]=await  (owner.execute('SELECT pg_backend_pid() AS pid') as Promise<Array<{"pid": number}>>);
    reset=accounts.update(IT_UID,member.uid,{password:'phase-three-race-password'});
    await waiting(connections[2],ownerPid);
    const [{pid:issuePid}]=await  (connections[1].execute('SELECT pg_backend_pid() AS pid') as Promise<Array<{"pid": number}>>);
    issuance=managers[1].issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash}).then(value=>( ({value} as CapturedOutcome<typeof value>)),error=>({error}));
    await waiting(connections[2],issuePid);
  }finally{release.resolve();await gate;}
  await reset;expect((await issuance).error).toBeInstanceOf(SessionError);
  expect((await  (owner.execute('SELECT count(*)::integer AS count FROM sessions WHERE account_uid=$1',[member.uid]) as Promise<Array<{"count": number}>>))[0].count).toBe(0);
})),postgresTestTimeout);

integration('real retention: busy inserts trigger short lock timeout without guard changes',()=>isolated(async(owner,connections)=>{
  await applyMigrations(owner);
  await owner.execute("INSERT INTO logs(action,outcome,event_class,event_kind,timestamp) VALUES ('old','success','limitable','guest_visit',clock_timestamp()-interval '40 days')");
  const acquired=deferred(),release=deferred();
  const writer=connections[0].transaction(async tx=>{await tx.execute("INSERT INTO logs(action,outcome) VALUES ('held_writer','success')");acquired.resolve();await release.promise;});
  try{
    await acquired.promise;
    const error=await rejected(retainLogs(connections[1],{kind:'guest_visit',apply:true}));
    expect(causeCode(error)).toBe('55P03');
    expect((await  (owner.execute("SELECT tgenabled FROM pg_trigger WHERE tgrelid='logs'::regclass AND tgname='logs_append_only'") as Promise<Array<{"tgenabled": string}>>))[0].tgenabled).toBe('O');
  }finally{release.resolve();await writer;}
  expect((await  (owner.execute("SELECT count(*)::integer AS count FROM logs WHERE action='old'") as Promise<Array<{"count": number}>>))[0].count).toBe(1);
}),postgresTestTimeout);

integration('real retention: statement timeout restores trigger and releases blocked log insert',()=>isolated(async(owner,connections)=>{
  await applyMigrations(owner);
  await owner.execute("INSERT INTO logs(action,outcome,event_class,event_kind,timestamp) VALUES ('old','success','limitable','guest_visit',clock_timestamp()-interval '40 days')");
  await owner.execute("CREATE FUNCTION fixture_slow_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(3); RETURN OLD; END $$");
  await owner.execute('CREATE TRIGGER fixture_slow_delete BEFORE DELETE ON logs FOR EACH ROW EXECUTE FUNCTION fixture_slow_delete()');
  const guardDisabled=deferred(),beginDelete=deferred();
  // Test-only barrier: observe a blocked insert before letting the real 1s DELETE timeout run.

  const paused: import('../../core/lib/db.ts').DatabaseAdapter={...connections[0],transaction:callback=>connections[0].transaction(tx=>callback({
    ...tx,execute: async<Row extends object>(sql: string,args?: unknown[]): Promise<Row[]>=>{
      const rows=await tx.execute(sql,args);
      if(sql==='ALTER TABLE logs DISABLE TRIGGER logs_append_only'){
        guardDisabled.resolve();await beginDelete.promise;
      }
      return  (rows as Row[]);
    },
  }))};
  const retention=retainLogs(paused,{kind:'guest_visit',apply:true}).then(value=>( ({value} as CapturedOutcome<typeof value>)),error=>({error}));
  let insertion;
  try{
    await within(guardDisabled.promise);
    const [{pid:insertPid}]=await  (connections[1].execute('SELECT pg_backend_pid() AS pid') as Promise<Array<{"pid": number}>>);
    insertion=connections[1].execute("INSERT INTO logs(action,outcome) VALUES ('waiting_insert','success')")
      .then(value=>( ({value} as CapturedOutcome<typeof value>)),error=>({error}));
    await waiting(owner,insertPid);
    beginDelete.resolve();
    const result=await retention;expect(causeCode(result.error)).toBe('57014');
    expect((await within(insertion)).error).toBeUndefined();
    expect((await  (owner.execute("SELECT count(*)::integer AS count FROM logs WHERE action='waiting_insert'") as Promise<Array<{"count": number}>>))[0].count).toBe(1);
    expect((await  (owner.execute("SELECT tgenabled FROM pg_trigger WHERE tgrelid='logs'::regclass AND tgname='logs_append_only'") as Promise<Array<{"tgenabled": string}>>))[0].tgenabled).toBe('O');
    expect((await  (owner.execute("SELECT count(*)::integer AS count FROM logs WHERE action='old'") as Promise<Array<{"count": number}>>))[0].count).toBe(1);
    await rejected(owner.execute("DELETE FROM logs WHERE action='old'"));
  }finally{
    beginDelete.resolve();await retention;if(insertion)await insertion;
    await owner.execute('DROP TRIGGER fixture_slow_delete ON logs');await owner.execute('DROP FUNCTION fixture_slow_delete()');
  }
}),postgresTestTimeout);

integration('real sessions: expiry during a queued touch cannot be revived',()=>isolated((owner,connections)=>sessionFixture(owner,async({wrap,config,member,hash})=>{
  let at=new Date();
  const manager=createSessionManager({database:wrap(connections[1]),config,now:()=>at});
  const issued=await manager.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
  await owner.execute('UPDATE sessions SET last_seen_at=$2 WHERE id=$1',[issued.session.id,new Date(at.getTime()-61000).toISOString()]);
  const before=(await  (owner.execute('SELECT last_seen_at FROM sessions WHERE id=$1',[issued.session.id]) as Promise<Array<{"last_seen_at": Date | string | null}>>))[0].last_seen_at;
  const acquired=deferred(),release=deferred();
  const holder=wrap(connections[0]).transaction(async tx=>{await  (tx.execute('SELECT id FROM sessions WHERE id=$1 FOR UPDATE',[issued.session.id]) as Promise<Array<{"id": string}>>);acquired.resolve();await release.promise;});
  let validation;
  try{
    await acquired.promise;const [{pid}]=await  (connections[1].execute('SELECT pg_backend_pid() AS pid') as Promise<Array<{"pid": number}>>);
    validation=manager.validate(issued.token).then(value=>( ({value} as CapturedOutcome<typeof value>)),error=>({error}));
    await waiting(owner,pid);
    at=new Date(issued.session.idleExpiresAt);
  }finally{release.resolve();await holder;}
  expect((await validation).error).toBeInstanceOf(SessionError);
  expect((await  (owner.execute('SELECT last_seen_at FROM sessions WHERE id=$1',[issued.session.id]) as Promise<Array<{"last_seen_at": Date | string | null}>>))[0].last_seen_at).toEqual(before);
})),postgresTestTimeout);
