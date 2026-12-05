// Shared Phase 2 service contract. Both engines execute it as the restricted runtime role.
import { expect } from 'bun:test';
import defaults from '../../dovetail.config.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { createAccountService } from '../../core/accounts/account.service.ts';
import { hashPassword,verifyPassword } from '../../core/lib/password.ts';
import { AuthorizationError,InputValidationError,AccountConflictError,AccountSlotError } from '../../core/errors/index.ts';
export const IT_UID='001-2026-09-0001';
export const FIXTURE_PASSWORD='phase-two-fixture';
export function accountConfig() {
  const config=structuredClone(defaults);
  config.permissions.grants={
    admin:{accounts:['view','create','update','delete'],news:['view','create','update','delete'],private:['view']},
    member:{news:['view','create','update','delete']},
    'view-only':{news:['view']},
  };
  config.roles.subsets.board={grants:{accounts:['view','create','update','delete'],news:['view','create','update','delete']}};
  return config;
}

export async function seedIT(db: import('../../core/lib/db.ts').Database) {
  await db.execute("UPDATE uid_counter SET value=1 WHERE name='account'");
  await db.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ($1,$2,$3,'IT')",
    [IT_UID,'IT-fixture',await hashPassword(FIXTURE_PASSWORD)]);
}

export async function rejected(promise: Promise<unknown>,Type: Function=Error,reason?: string): Promise<Error & {reason?: string}> {
  const error=await promise.then(()=>undefined,cause=>cause);
  expect(error).toBeInstanceOf(Type);
  if(reason)expect(error.reason).toBe(reason);
  return  (error as Error & {reason?: string});
}

export async function runAccountsContract(owner: import('../../core/lib/db.ts').Database) {
  await applyMigrations(owner);
  await seedIT(owner);
  await withRuntimeDatabase(owner,async db=>{
    expect((await  (db.execute('SELECT current_user AS role') as Promise<Array<{"role": string}>>))[0].role).toBe('dovetail_runtime');
    const config=accountConfig();
    const service=createAccountService({database:db,config,now:()=>new Date('2026-09-01T00:00:00Z')});
    const counter=async()=> (await  (db.execute("SELECT value::text AS value FROM uid_counter WHERE name='account'") as Promise<Array<{"value": string}>>))[0].value;

    const input=(username: string,role: string='member',subset: string | null=null)=>({username,password:FIXTURE_PASSWORD,role,subset});
    await db.execute("INSERT INTO sessions(id,actor_uid,account_uid,role,idle_expires_at,absolute_expires_at) VALUES ('fixture-session',$1,$1,'IT',clock_timestamp()+interval '15 minutes',clock_timestamp()+interval '1 hour')",[IT_UID]);
    const member=await service.create(IT_UID,input('  Alice  '),{sessionId:'fixture-session',ip:'127.0.0.1'});
    expect(member.username).toBe('Alice'); expect(member.createdBy).toBe(IT_UID);
    expect(member.uid).toBe('003-2026-09-0002');
    expect(member).not.toHaveProperty('passwordHash'); expect(member).not.toHaveProperty('password');
    expect(await verifyPassword(FIXTURE_PASSWORD,(await  (db.execute('SELECT password_hash AS hash FROM accounts WHERE uid=$1',[member.uid]) as Promise<Array<{"hash": string}>>))[0].hash)).toBe(true);
    const [createdLog]=await  (db.execute("SELECT actor_uid,action,module,target_uid,outcome,session_id,ip,timestamp FROM logs WHERE action='created'") as Promise<Array<{"actor_uid": string; "action": string; "module": string; "target_uid": string; "outcome": string; "session_id": string; "ip": string; "timestamp": Date | string | null}>>);
    expect({...createdLog,timestamp:undefined}).toEqual({actor_uid:IT_UID,action:'created',module:'accounts',target_uid:member.uid,outcome:'success',session_id:'fixture-session',ip:'127.0.0.1',timestamp:undefined});
    expect(Number.isFinite(new Date( (createdLog.timestamp as Date | string)).getTime())).toBe(true);
    expect(member.createdAt).toBeInstanceOf(Date);
    const baseline=await counter();
    for(const bad of [{...input('bad'),password:'short'},{...input('bad'),username:' '},
      {...input('bad'),createdBy:member.uid},{...input('bad'),passwordHash:'caller-hash'},
      {...input('bad'),subset:'board'},{...input('bad'),role:'root'}]){
      await rejected(service.create(IT_UID,bad),InputValidationError);
      expect(await counter()).toBe(baseline);
    }
    await rejected(service.create(member.uid,{role:'root'}),AuthorizationError,'DENY_HIERARCHY');
    expect(await counter()).toBe(baseline);
    await rejected(service.create(IT_UID,input('new-IT','IT')),AuthorizationError,'DENY_PROTECTED_IT');
    expect(await counter()).toBe(baseline);
    await rejected(service.create(IT_UID,input('aLiCe')),AccountConflictError);
    expect(await counter()).toBe(baseline);
    await service.update(IT_UID,member.uid,{username:'aLICE'});
    expect((await service.get(IT_UID,member.uid)).username).toBe('aLICE');
    const other=await service.create(IT_UID,input('other'));
    await rejected(service.update(IT_UID,other.uid,{username:'ALICE'}),AccountConflictError);
    await service.delete(IT_UID,member.uid);
    await rejected(service.create(IT_UID,input('alice')),AccountConflictError);
    expect((await service.list(IT_UID)).some(row=>row.uid===member.uid)).toBe(false);
    expect((await service.list(IT_UID,{includeDeleted:true})).some(row=>row.uid===member.uid)).toBe(true);
    await service.update(IT_UID,member.uid,{status:'active'});

    const board=await service.create(IT_UID,input('board','admin','board'));
    const peer=await service.create(IT_UID,input('peer','admin','board'));
    const wide=await service.create(IT_UID,input('wide','admin'));
    const original = await service.get(board.uid, member.uid);
    await service.update(IT_UID, member.uid, { status: 'suspended' });
    expect((await service.update(board.uid, member.uid, { username: 'Alice-stale-edit' })).status).toBe('suspended');
    await rejected(service.update(board.uid, member.uid, { role: 'view-only', expected: { role: original.role, subset: original.subset, status: original.status } }), AccountConflictError);
    expect((await service.get(board.uid, member.uid)).role).toBe('member');
    await service.update(IT_UID, member.uid, { status: 'active', expected: { role: 'member', subset: null, status: 'suspended' } });
    expect((await service.list(board.uid)).some(row=>row.role==='IT')).toBe(false);
    await rejected(service.get(board.uid,IT_UID),AuthorizationError,'DENY_PROTECTED_IT');
    for(const request of [
      () => service.update(board.uid,wide.uid,{username:'blocked'}),
      () => service.update(board.uid,wide.uid,{password:'different-fixture'}),
      () => service.delete(board.uid,wide.uid),
      () => service.create(board.uid,input('wide-created','admin')),
    ])await rejected(request(),AuthorizationError,'DENY_DELEGATION');
    await service.update(board.uid,peer.uid,{username:'peer-renamed'});
    const noPeers=structuredClone(config); noPeers.roles.adminManagesAdmins=false;
    const restricted=createAccountService({database:db,config:noPeers});
    await rejected(restricted.update(board.uid,peer.uid,{username:'blocked'}),AuthorizationError,'DENY_ADMIN_PEER_DISABLED');
    await rejected(service.delete(IT_UID,IT_UID),AuthorizationError,'DENY_PROTECTED_IT');
    await rejected(service.update(IT_UID,IT_UID,{status:'suspended'}),AuthorizationError,'DENY_PROTECTED_IT');
    await rejected(service.update(IT_UID,IT_UID,{uid:'changed'}),InputValidationError);

    const slots=structuredClone(config); slots.roles.adminSlots=3;
    const limited=createAccountService({database:db,config:slots});
    await rejected(limited.create(IT_UID,input('full','admin')),AccountSlotError);
    await service.update(IT_UID,peer.uid,{status:'suspended'});
    await rejected(limited.create(IT_UID,input('still-full','admin')),AccountSlotError);
    await service.delete(IT_UID,peer.uid);
    const replacement=await limited.create(IT_UID,input('replacement','admin','board'));
    await rejected(limited.update(IT_UID,peer.uid,{status:'active'}),AccountSlotError);
    await service.delete(IT_UID,replacement.uid);


    const addSession=async (id: string)=>db.execute("INSERT INTO sessions(id,actor_uid,account_uid,role,idle_expires_at,absolute_expires_at) SELECT $1,uid,uid,role,now()+interval '1 hour',now()+interval '2 hours' FROM accounts WHERE uid=$2",[id,member.uid]);

    const revoked=async (id: string)=>{const value=(await  (db.execute('SELECT revoked_at FROM sessions WHERE id=$1',[id]) as Promise<Array<{"revoked_at": Date | string | null}>>))[0].revoked_at;return value==null?value:new Date(value);};
    await addSession('username-session');
    await service.update(IT_UID,member.uid,{username:'Alice-renamed'});
    expect(await revoked('username-session')).toBeNull();
    await service.update(IT_UID,member.uid,{password:'different-fixture'});
    expect(await revoked('username-session')).toBeInstanceOf(Date);
    await addSession('role-session');
    const changed=await service.update(IT_UID,member.uid,{role:'admin',subset:'board'});
    expect(changed.uid).toBe(member.uid);
    expect(await revoked('role-session')).toBeInstanceOf(Date);
    await addSession('subset-session');
    await service.update(IT_UID,member.uid,{subset:null});
    expect(await revoked('subset-session')).toBeInstanceOf(Date);
    await addSession('status-session');
    await service.update(IT_UID,member.uid,{status:'suspended'});
    expect(await revoked('status-session')).toBeInstanceOf(Date);
    await rejected(service.create(member.uid,input('inactive')),AuthorizationError,'DENY_INACTIVE_ACTOR');
    await service.update(IT_UID,member.uid,{status:'active'});

    await owner.execute("CREATE FUNCTION fixture_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$");
    await owner.execute('CREATE TRIGGER fixture_fail_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fixture_fail_audit()');
    try {
      const before=await counter();
      await rejected(service.create(IT_UID,input('must-rollback')));
      expect(await counter()).toBe(before);
      expect(await  (db.execute("SELECT uid FROM accounts WHERE username='must-rollback'") as Promise<Array<{"uid": string}>>)).toEqual([]);
      await addSession('rollback-session');
      const [original]=await  (db.execute('SELECT password_hash,status FROM accounts WHERE uid=$1',[member.uid]) as Promise<Array<{"password_hash": string; "status": string}>>);
      await rejected(service.update(IT_UID,member.uid,{password:'rollback-fixture',status:'suspended'}));
      expect((await  (db.execute('SELECT password_hash,status FROM accounts WHERE uid=$1',[member.uid]) as Promise<Array<{"password_hash": string; "status": string}>>))[0]).toEqual(original);
      expect(await revoked('rollback-session')).toBeNull();
      const failure=await rejected(service.create('missing-actor',input('denied')));
      expect(failure).not.toBeInstanceOf(AuthorizationError); // Failed denial audit must surface.
    }finally{
      await owner.execute('DROP TRIGGER fixture_fail_audit ON logs');
      await owner.execute('DROP FUNCTION fixture_fail_audit()');
    }
    const denied=await  (db.execute("SELECT actor_uid,action,module,target_uid,outcome,session_id,ip FROM logs WHERE outcome='denied'") as Promise<Array<{"actor_uid": string; "action": string; "module": string; "target_uid": string; "outcome": string; "session_id": string; "ip": string}>>);
    expect(denied.length).toBeGreaterThan(0);
    expect(denied.every(row=>row.module==='accounts'&&row.session_id===null&&row.ip===null)).toBe(true);
    expect(JSON.stringify(await db.execute('SELECT * FROM logs'))).not.toContain(FIXTURE_PASSWORD);
    expect(JSON.stringify(await service.list(IT_UID,{includeDeleted:true}))).not.toContain('$argon2id$');
    await rejected(db.execute('DELETE FROM logs'));
    await rejected(db.execute('TRUNCATE accounts'));
  });
}
