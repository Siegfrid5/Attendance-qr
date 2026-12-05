// Tier 3: shared restricted-role contracts and independent-connection account races.
import type { CapturedOutcome } from '../helpers/runtime.ts';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import type { Database, DatabaseTransaction, SqlExecutor } from '../../core/lib/db.ts';
import {test,expect} from 'bun:test';
import {applyMigrations} from '../../scripts/migrate.ts';
import {runAccountsContract,accountConfig,seedIT,IT_UID,FIXTURE_PASSWORD,rejected} from '../../adapters/contract-tests/accounts.contract.ts';
import {runUsernameMigrationContract} from '../../adapters/contract-tests/username-migration.contract.ts';
import {withRuntimeDatabase,postgresTestTimeout} from '../helpers/runtime.ts';
import {createAccountService} from '../../core/accounts/account.service.ts';
import {AccountConflictError,AccountSlotError,AuthorizationError} from '../../core/errors/index.ts';
const url= (process.env.TEST_DATABASE_URL as string);
if(!url&&(process.env.CI==='true'||process.env.CI==='1'))throw new Error('CI REQUIRES TEST_DATABASE_URL');
const integration=url?test:test.skip;

async function isolated(callback: (db: import('../../core/lib/db.ts').DatabaseAdapter, schema: string) => Promise<void>){
  return withPostgresSchema(url,'dovetail_accounts_',callback);
}

const input=(username: string,role: string='member',subset: string | null=null)=>({username,password:FIXTURE_PASSWORD,role,subset});

const counter=async (db: import('../../core/lib/db.ts').Database)=>(await  (db.execute("SELECT value::text AS value FROM uid_counter WHERE name='account'") as Promise<Array<{"value": string}>>))[0].value;

async function prepared(db: import('../../core/lib/db.ts').Database,schema: string,callback: (runtime: import('../../core/lib/db.ts').Database, connections: import('../../core/lib/db.ts').DatabaseAdapter[], wrap: (database: import('../../core/lib/db.ts').Database) => import('../../core/lib/db.ts').Database) => Promise<void>){
  await applyMigrations(db);await seedIT(db);
  await withRuntimeDatabase(db,async(runtime,wrap)=>{
    const connections=Array.from({length:8},()=>createFixtureConnection(db,url,schema));
    try{await callback(runtime,connections,wrap);}finally{await Promise.all(connections.map(db=>db.close()));}
  });
}
integration('real accounts: restricted-role service, audits, counters and revocation',()=>isolated(runAccountsContract),postgresTestTimeout);
integration('real username migration: collision rollback and case-insensitive uniqueness',()=>isolated(runUsernameMigrationContract),postgresTestTimeout);
integration('real account concurrency: case-insensitive names, counters and reconnection',()=>isolated((db,schema)=>prepared(db,schema,async(runtime,connections,wrap)=>{
  const config=accountConfig();
  const services=connections.map(connection=>createAccountService({database:wrap(connection),config,now:()=>new Date('2026-09-01T00:00:00Z')}));
  const outcomes=await Promise.allSettled(Array.from({length:16},(_,i)=>services[i%8].create(IT_UID,input(i%2?'SharedUser':'sHaReDuSeR'))));
  expect(outcomes.filter(row=>row.status==='fulfilled')).toHaveLength(1);
  expect(outcomes.filter(row=>row.status==='rejected').every(row=>row.reason instanceof AccountConflictError)).toBe(true);
  expect(await counter(runtime)).toBe('2');
  const reopened=createFixtureConnection(db,url,schema);
  try{
    const service=createAccountService({database:wrap(reopened),config,now:()=>new Date('2026-09-01T00:00:00Z')});
    const account=await service.create(IT_UID,input('after-reconnect'));
    expect(account.uid).toBe('003-2026-09-0003');
    const before=await counter(runtime);
    await rejected(wrap(reopened).transaction(async tx=>{await tx.nextCounter('account');throw new Error('rollback counter fixture');}));
    expect(await counter(runtime)).toBe(before);
  }finally{await reopened.close();}
})),postgresTestTimeout);
integration('real account concurrency: admin creation, promotion and restoration slots',()=>isolated((db,schema)=>prepared(db,schema,async(runtime,connections,wrap)=>{
  const config=accountConfig();config.roles.adminSlots=1;
  const services=connections.map(connection=>createAccountService({database:wrap(connection),config}));
  const outcomes=await Promise.allSettled(services.map((service,i)=>service.create(IT_UID,input('admin-'+i,'admin','board'))));
  const successful=outcomes.filter(row=>row.status==='fulfilled');
  expect(successful).toHaveLength(1);
  expect(outcomes.filter(row=>row.status==='rejected').every(row=>row.reason instanceof AccountSlotError)).toBe(true);
  expect(await counter(runtime)).toBe('2');
  const winner=successful[0].value;
  await services[0].update(IT_UID,winner.uid,{status:'suspended'});
  await rejected(services[1].create(IT_UID,input('suspended-still-counts','admin','board')),AccountSlotError);
  await services[0].delete(IT_UID,winner.uid);
  const replacement=await services[1].create(IT_UID,input('replacement','admin','board'));
  await rejected(services[0].update(IT_UID,winner.uid,{status:'active'}),AccountSlotError);
  const first=await services[0].create(IT_UID,input('promote-first'));
  const second=await services[1].create(IT_UID,input('promote-second'));
  await services[0].delete(IT_UID,replacement.uid);
  const promotions=await Promise.allSettled([
    services[0].update(IT_UID,first.uid,{role:'admin',subset:'board'}),
    services[1].update(IT_UID,second.uid,{role:'admin',subset:'board'}),
  ]);
  expect(promotions.filter(row=>row.status==='fulfilled')).toHaveLength(1);
  expect(promotions.filter(row=>row.status==='rejected')[0].reason).toBeInstanceOf(AccountSlotError);
  expect((await  (runtime.execute("SELECT count(*)::integer AS count FROM accounts WHERE role='admin' AND status<>'deleted'") as Promise<Array<{"count": number}>>))[0].count).toBe(1);
  expect(await counter(runtime)).toBe('5');
})),postgresTestTimeout);
integration('real account concurrency: queued request reloads demoted actor',()=>{
  // One budget includes setup; reserve 5% of the existing timeout for failure cleanup.
  const deadline=performance.now()+postgresTestTimeout*0.95;
  function deferred(){
    let resolve!: () => void;
    const promise=new Promise<void>(done=>{resolve=done;});
    return {promise,resolve};
  }
  async function waitFor<T>(promise: Promise<T>,event: string,operation?: Promise<CapturedOutcome<unknown>>): Promise<T>{
    const message='Actor-demotion barrier timed out waiting for '+event;
    const remaining=deadline-performance.now();
    if(remaining<=0)throw new Error(message);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),remaining);});
    const premature=operation?.then(result=>{throw result.error ?? new Error('Account operation ended before barrier: '+event);});
    try{return await Promise.race(premature?[promise,timeout,premature]:[promise,timeout]);}
    finally{clearTimeout(timer);}
  }
  const captured=<T>(operation: Promise<T>): Promise<CapturedOutcome<T>>=>operation.then(value=>({value}),error=>({error}));
  const isAccountLock=(sql: string)=>sql.includes('pg_advisory_xact_lock')&&sql.includes('dovetail account mutations');
  function observe(database: Database,execute: (tx: DatabaseTransaction) => SqlExecutor['execute']): Database{
    return {...database,transaction:callback=>database.transaction(tx=>callback({...tx,execute:execute(tx)}))};
  }
  return isolated((db,schema)=>prepared(db,schema,async(runtime,connections,wrap)=>{
    const config=accountConfig();
    const setup=createAccountService({database:wrap(connections[0]),config});
    const actor=await setup.create(IT_UID,input('queued-admin','admin','board'));
    const before=await counter(runtime);
    const demotionLocked=deferred(),creationSubmitted=deferred(),releaseDemotion=deferred();
    let creationLockAcquired=false,actorRead=false,loadedRole: unknown;
    const demotionDatabase=observe(wrap(connections[1]),tx=>async<Row extends object>(sql: string,args?: unknown[]): Promise<Row[]>=>{
      const rows=await tx.execute<Row>(sql,args);
      if(isAccountLock(sql)){
        demotionLocked.resolve();
        await waitFor(releaseDemotion.promise,'release of the demotion lock');
      }
      return rows;
    });
    const creationDatabase=observe(wrap(connections[2]),tx=>async<Row extends object>(sql: string,args?: unknown[]): Promise<Row[]>=>{
      const readsActor=!actorRead&&sql.startsWith('SELECT uid, username, password_hash')&&args?.[0]===actor.uid;
      if(readsActor&&!creationLockAcquired)
        throw new Error('Actor was loaded before the account-mutation advisory lock was acquired');
      const pending=tx.execute<Row>(sql,args);
      if(isAccountLock(sql))creationSubmitted.resolve();
      const rows=await pending;
      if(isAccountLock(sql))creationLockAcquired=true;
      if(readsActor){actorRead=true;loadedRole=(rows[0] as {role?: unknown}).role;}
      return rows;
    });
    const demoter=createAccountService({database:demotionDatabase,config});
    const creator=createAccountService({database:creationDatabase,config});
    const demotion=captured(demoter.update(IT_UID,actor.uid,{role:'view-only',subset:null}));
    let attempt: ReturnType<typeof captured<Awaited<ReturnType<typeof creator.create>>>> | undefined;
    try{
      await waitFor(demotionLocked.promise,'demotion to acquire the advisory lock',demotion);
      attempt=captured(creator.create(actor.uid,input('must-not-exist')));
      // Submission occurs before awaiting the genuine SQL query, while demotion holds its lock.
      await waitFor(creationSubmitted.promise,'creation to submit its advisory-lock query',attempt);
      expect(creationLockAcquired).toBe(false);
      releaseDemotion.resolve();
      const demoted=await waitFor(demotion,'demotion to commit');
      expect(demoted.error).toBeUndefined();
      expect(demoted.value?.role).toBe('view-only');
      const result=await waitFor(attempt,'creation to finish after demotion');
      expect(result.error).toBeInstanceOf(AuthorizationError);
      expect((result.error as AuthorizationError).reason).toBe('DENY_READ_ONLY');
      expect(creationLockAcquired).toBe(true);
      expect(actorRead).toBe(true);
      expect(loadedRole).toBe('view-only');
      expect(await counter(runtime)).toBe(before);
      expect(await runtime.execute("SELECT uid FROM accounts WHERE username='must-not-exist'")).toEqual([]);
      expect((await runtime.execute<{outcome: string}>("SELECT outcome FROM logs WHERE actor_uid=$1 AND action='created'",[actor.uid]))[0].outcome).toBe('denied');
    }finally{
      releaseDemotion.resolve();
      await Promise.allSettled(attempt?[demotion,attempt]:[demotion]);
    }
  }));
},postgresTestTimeout);
