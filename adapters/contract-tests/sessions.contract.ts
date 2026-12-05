// Shared Phase 3 contract, run under restricted privileges on both engines.
import type { Database } from '../../core/lib/db.ts';
import type { DovetailConfig } from '../../core/lib/validate.ts';
import type { AccountService } from '../../core/accounts/account.service.ts';
import type { PublicAccount } from '../../core/accounts/account.model.ts';
import type { RuntimeWrapper } from '../../tests/helpers/runtime.ts';
import {expect} from 'bun:test';
import {applyMigrations} from '../../scripts/migrate.ts';
import {withRuntimeDatabase} from '../../tests/helpers/runtime.ts';
import {accountConfig,seedIT,IT_UID,FIXTURE_PASSWORD,rejected} from './accounts.contract.ts';
import {createAccountService} from '../../core/accounts/account.service.ts';
import {createSessionManager} from '../../core/session/session-manager.ts';
import {createLogger} from '../../core/logging/logger.ts';
import {sessionDigest,newSessionToken} from '../../core/session/tokens.ts';
import {SessionError,GuestCapacityError} from '../../core/errors/index.ts';

export async function sessionFixture(owner: import('../../core/lib/db.ts').Database,callback: SessionFixtureCallback){
  await applyMigrations(owner);await seedIT(owner);
  return withRuntimeDatabase(owner,async(database,wrap)=>{
    const config=accountConfig();config.limits.overrides={logging:{guest_visit:{sampling:1}},sessions:{liveGuestCap:2}};
    const accounts=createAccountService({database,config});
    const member=await accounts.create(IT_UID,{username:'session-member',password:FIXTURE_PASSWORD,role:'member'});
    const hash=(await  (database.execute('SELECT password_hash AS hash FROM accounts WHERE uid=$1',[member.uid]) as Promise<Array<{"hash": string}>>))[0].hash;
    return callback({database,wrap,config,accounts,member,hash});
  });
}

export async function runSessionsContract(owner: import('../../core/lib/db.ts').Database){
  return sessionFixture(owner,async({database,config,accounts,member,hash})=>{
    expect((await  (database.execute('SHOW transaction_isolation') as Promise<Array<{"transaction_isolation": string}>>))[0].transaction_isolation).toBe('read committed');
    let at=new Date('2026-10-12T00:00:00Z');
    const logger=createLogger({database,config,random:()=>0});
    const sessions=createSessionManager({database,config,logger,now:()=>at});
    const first= (await sessions.issueGuest({ip:'127.0.0.1'}) as import('../../core/session/session-manager.ts').IssuedSession),second= (await sessions.issueGuest() as import('../../core/session/session-manager.ts').IssuedSession);
    expect(first.actor.uid).toMatch(/^004-2026-10-[5-9][0-9]{3}-0001$/);
    expect(first.session.id).toBe(await sessionDigest(first.token));
    expect(first.session.accountUid).toBeNull();
    const [stored]=await  (database.execute('SELECT id FROM sessions WHERE actor_uid=$1',[first.actor.uid]) as Promise<Array<{"id": string}>>);
    expect(stored.id).not.toBe(first.token);expect(stored.id).toHaveLength(64);
    const before=(await  (database.execute("SELECT value::text AS value FROM uid_counter WHERE name='guest'") as Promise<Array<{"value": string}>>))[0].value;
    const anonymous=await sessions.issueGuest();
    expect(anonymous).toEqual({kind:'anonymous',actor:null,session:null});
    expect((await  (database.execute("SELECT value::text AS value FROM uid_counter WHERE name='guest'") as Promise<Array<{"value": string}>>))[0].value).toBe(before);
    const deny=structuredClone(config); (deny.limits.overrides.sessions as {onGuestCapacity: string}).onGuestCapacity='deny';
    await rejected(createSessionManager({database,config:deny,now:()=>at}).issueGuest(),GuestCapacityError);
    const mandatory=async()=> (await  (database.execute("SELECT count(*)::integer AS count FROM logs WHERE event_class='mandatory'") as Promise<Array<{"count": number}>>))[0].count;
    const mandatoryBefore=await mandatory();
    await database.execute('UPDATE sessions SET idle_expires_at=$2 WHERE id=$1',[first.session.id,at.toISOString()]);
    const replacement= (await sessions.issueGuest() as import('../../core/session/session-manager.ts').IssuedSession);
    expect(replacement.kind).toBe('session');expect(await mandatory()).toBe(mandatoryBefore);
    expect(await  (database.execute('SELECT id FROM sessions WHERE id=$1',[first.session.id]) as Promise<Array<{"id": string}>>)).toEqual([]);
    expect((await  (database.execute('SELECT count(*)::integer AS count FROM sessions WHERE account_uid IS NULL') as Promise<Array<{"count": number}>>))[0].count).toBe(2);
    await sessions.revoke(second.token);
    const reclaimed=await sessions.issueGuest();
    expect(reclaimed.kind).toBe('session');expect(await mandatory()).toBe(mandatoryBefore);
    expect(await  (database.execute('SELECT id FROM sessions WHERE id=$1',[second.session.id]) as Promise<Array<{"id": string}>>)).toEqual([]);

    const authenticated=await sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash,replaceToken:replacement.token});
    expect(authenticated.actor.uid).toBe(member.uid);
    expect((await  (database.execute('SELECT revoked_at FROM sessions WHERE id=$1',[replacement.session.id]) as Promise<Array<{"revoked_at": Date | string | null}>>))[0].revoked_at).not.toBeNull();
    const initial=await sessions.validate(authenticated.token);
    expect(initial.actor).toEqual({uid:member.uid,username:member.username,role:'member',subset:null,status:'active'});
    at=new Date(at.getTime()+59000);
    expect((await sessions.validate(authenticated.token)).session.lastSeenAt).toEqual(initial.session.lastSeenAt);
    at=new Date(at.getTime()+1000);
    const touched=await sessions.validate(authenticated.token);
    expect(new Date(touched.session.lastSeenAt).getTime()).toBe(at.getTime());
    expect(touched.session.absoluteExpiresAt).toEqual(initial.session.absoluteExpiresAt);
    expect(new Date(touched.session.idleExpiresAt).getTime()).toBe(at.getTime()+config.session.expiry.member.idleSeconds*1000);

    const logCount=async()=> (await  (database.execute('SELECT count(*)::integer AS count FROM logs') as Promise<Array<{"count": number}>>))[0].count;
    const countBefore=await logCount();
    for(let i=0;i<5;i++){await rejected(sessions.validate(newSessionToken()),SessionError);await rejected(sessions.validate('bad'),SessionError);}
    expect(await logCount()).toBe(countBefore);
    await database.execute("UPDATE accounts SET status='suspended' WHERE uid=$1",[member.uid]);
    await rejected(sessions.validate(authenticated.token),SessionError);expect(await logCount()).toBe(countBefore);
    await database.execute("UPDATE accounts SET status='deleted' WHERE uid=$1",[member.uid]);
    await rejected(sessions.validate(authenticated.token),SessionError);
    await database.execute("UPDATE accounts SET status='active',role='admin' WHERE uid=$1",[member.uid]);
    await rejected(sessions.validate(authenticated.token),SessionError);
    await database.execute("UPDATE accounts SET role='member' WHERE uid=$1",[member.uid]);
    expect((await sessions.validate(authenticated.token)).actor.role).toBe('member');
    const changedConfig=structuredClone(config); (changedConfig.permissions.grants.member as import('../../core/lib/validate.ts').GrantMap).news=[];
    expect((await createSessionManager({database,config:changedConfig,now:()=>at}).validate(authenticated.token)).actor.uid).toBe(member.uid);
    await sessions.revoke(authenticated.token);
    await rejected(sessions.validate(authenticated.token),SessionError);
    expect((await  (database.execute("SELECT count(*)::integer AS count FROM logs WHERE action='session_invalid'") as Promise<Array<{"count": number}>>))[0].count).toBe(0);
    const enabled=structuredClone(config); (enabled.limits.overrides.logging as {session_failure: {enabled: boolean}}).session_failure={enabled:true};
    const noisy=createSessionManager({database,config:enabled,now:()=>at});
    await rejected(noisy.validate(authenticated.token),SessionError);
    expect((await  (database.execute("SELECT event_class,event_kind,session_id FROM logs WHERE action='session_invalid'") as Promise<Array<{"event_class": string; "event_kind": string; "session_id": string}>>))[0])
      .toEqual({event_class:'limitable',event_kind:'session_failure',session_id:authenticated.session.id});

    const current=await sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
    at=new Date(current.session.idleExpiresAt);
    const expiredBefore=await logCount();await rejected(sessions.validate(current.token),SessionError);expect(await logCount()).toBe(expiredBefore);
    at=new Date('2026-10-13T00:00:00Z');
    const absolute=await sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
    at=new Date(absolute.session.absoluteExpiresAt);
    await rejected(sessions.validate(absolute.token),SessionError);
    const itHash=(await  (database.execute('SELECT password_hash AS hash FROM accounts WHERE uid=$1',[IT_UID]) as Promise<Array<{"hash": string}>>))[0].hash;
    await rejected(sessions.issueAuthenticated({accountUid:IT_UID,verifiedPasswordHash:itHash}),SessionError);
    await rejected(sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash,channel:'overwatch'}),SessionError);
    await rejected(sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:'stale-hash'}),SessionError);
    const it=await sessions.issueAuthenticated({accountUid:IT_UID,verifiedPasswordHash:itHash,channel:'overwatch'});
    expect(it.actor.role).toBe('IT');
    expect(new Date(it.session.idleExpiresAt).getTime()-new Date(it.session.createdAt).getTime()).toBe(900000);
    at=new Date(it.session.idleExpiresAt);await rejected(sessions.validate(it.token),SessionError);
    expect((await  (database.execute("SELECT event_class FROM logs WHERE action='session_invalid' AND actor_uid=$1",[IT_UID]) as Promise<Array<{"event_class": string}>>))[0].event_class).toBe('mandatory');
    at=new Date('2026-10-14T00:00:00Z');
    const toRevoke=await sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
    await sessions.revokeAll(member.uid);await rejected(sessions.validate(toRevoke.token),SessionError);
    const passwordSession=await sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash});
    await accounts.update(IT_UID,member.uid,{password:'phase-three-replacement'});
    await rejected(sessions.validate(passwordSession.token),SessionError);
    await rejected(sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:hash}),SessionError);

    const latestHash=(await  (database.execute('SELECT password_hash AS hash FROM accounts WHERE uid=$1',[member.uid]) as Promise<Array<{"hash": string}>>))[0].hash;
    const rollbackSource=await sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:latestHash});
    await owner.execute("CREATE FUNCTION fixture_auth_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_kind='authentication' THEN RAISE EXCEPTION 'fixture auth audit failure'; END IF; RETURN NEW; END $$");
    await owner.execute('CREATE TRIGGER fixture_auth_audit_failure BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fixture_auth_audit_failure()');
    try{
      const count=(await  (database.execute('SELECT count(*)::integer AS count FROM sessions') as Promise<Array<{"count": number}>>))[0].count;
      await rejected(sessions.issueAuthenticated({accountUid:member.uid,verifiedPasswordHash:latestHash,replaceToken:rollbackSource.token}));
      expect((await  (database.execute('SELECT count(*)::integer AS count FROM sessions') as Promise<Array<{"count": number}>>))[0].count).toBe(count);
      expect((await  (database.execute('SELECT revoked_at FROM sessions WHERE id=$1',[rollbackSource.session.id]) as Promise<Array<{"revoked_at": Date | string | null}>>))[0].revoked_at).toBeNull();
      await rejected(sessions.revoke(rollbackSource.token));
      expect((await  (database.execute('SELECT revoked_at FROM sessions WHERE id=$1',[rollbackSource.session.id]) as Promise<Array<{"revoked_at": Date | string | null}>>))[0].revoked_at).toBeNull();
      await rejected(sessions.revokeAll(member.uid));
      expect((await  (database.execute('SELECT revoked_at FROM sessions WHERE id=$1',[rollbackSource.session.id]) as Promise<Array<{"revoked_at": Date | string | null}>>))[0].revoked_at).toBeNull();
    }finally{await owner.execute('DROP TRIGGER fixture_auth_audit_failure ON logs');await owner.execute('DROP FUNCTION fixture_auth_audit_failure()');}

    const unlimited=structuredClone(config); (unlimited.limits.overrides.sessions as {liveGuestCap: number | null}).liveGuestCap=null;
    unlimited.limits.overrides.logging={...unlimited.limits.overrides.logging,guest_visit:{...unlimited.limits.overrides.logging?.guest_visit,enabled:false}};
    const silent=createSessionManager({database,config:unlimited,now:()=>at});
    const visitsBefore=(await  (database.execute("SELECT count(*)::integer AS count FROM logs WHERE event_kind='guest_visit'") as Promise<Array<{"count": number}>>))[0].count;
    const silentGuest=await silent.issueGuest();expect(silentGuest.kind).toBe('session');
    expect((await  (database.execute("SELECT count(*)::integer AS count FROM logs WHERE event_kind='guest_visit'") as Promise<Array<{"count": number}>>))[0].count).toBe(visitsBefore);

    unlimited.limits.overrides.logging={...unlimited.limits.overrides.logging,guest_visit:{...unlimited.limits.overrides.logging?.guest_visit,enabled:true}};
    await owner.execute("CREATE FUNCTION fixture_guest_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_kind='guest_visit' THEN RAISE EXCEPTION 'fixture guest audit failure'; END IF; RETURN NEW; END $$");
    await owner.execute('CREATE TRIGGER fixture_guest_audit_failure BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fixture_guest_audit_failure()');
    try{
      const counterBefore=(await  (database.execute("SELECT value::text AS value FROM uid_counter WHERE name='guest'") as Promise<Array<{"value": string}>>))[0].value;
      const sessionsBefore=(await  (database.execute('SELECT count(*)::integer AS count FROM sessions') as Promise<Array<{"count": number}>>))[0].count;
      await rejected(createSessionManager({database,config:unlimited,now:()=>at}).issueGuest());
      expect((await  (database.execute("SELECT value::text AS value FROM uid_counter WHERE name='guest'") as Promise<Array<{"value": string}>>))[0].value).toBe(counterBefore);
      expect((await  (database.execute('SELECT count(*)::integer AS count FROM sessions') as Promise<Array<{"count": number}>>))[0].count).toBe(sessionsBefore);
    }finally{await owner.execute('DROP TRIGGER fixture_guest_audit_failure ON logs');await owner.execute('DROP FUNCTION fixture_guest_audit_failure()');}
    const text=JSON.stringify(await database.execute('SELECT id::text,actor_uid,action,session_id,event_class,event_kind FROM logs'));
    for(const raw of [first.token,authenticated.token,hash,FIXTURE_PASSWORD])expect(text).not.toContain(raw);
  });
}

export interface SessionFixture {
  database: Database; wrap: RuntimeWrapper; config: DovetailConfig;
  accounts: AccountService; member: PublicAccount; hash: string;
}
export type SessionFixtureCallback = (fixture: SessionFixture) => Promise<void>;
