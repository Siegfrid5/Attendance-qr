// Tier 1: security helpers and limits need no database.
import {test,expect} from 'bun:test';
import {spawnSync} from 'node:child_process';
import defaults from '../../dovetail.config.ts';
import {validateConfig,resolveLimits} from '../../core/lib/validate.ts';
import {classifyEvent,createLogger} from '../../core/logging/logger.ts';
import {dispatchHooks} from '../../core/logging/hooks.ts';
import {newSessionToken,sessionDigest,csrfKey,csrfToken,verifyCsrf} from '../../core/session/tokens.ts';
import {cookieHeader,readCredentials} from '../../core/session/cookies.ts';
import {createSessionBridge} from '../../core/logging/session-bridge.ts';
import {ConfigurationError,SessionError,CsrfError} from '../../core/errors/index.ts';
const secret='A'.repeat(43);
const hasNode=spawnSync('node',['--version'],{encoding:'utf8'}).status===0;
if(!hasNode&&(process.env.CI==='true'||process.env.CI==='1'))throw new Error('CI requires Node Web Crypto compatibility');
if(!hasNode)console.warn('*** NODE WEB CRYPTO TEST SKIPPED: install Node 22.20.0 ***');
const compatibilityTest=hasNode?test:test.skip;
test('limits: three profiles and validated per-value overrides',()=>{
  expect(resolveLimits(defaults.limits).storage.quotaBytes).toBe(400*1024*1024);
  expect(resolveLimits({profile:'standard'}).sessions.liveGuestCap).toBe(50000);
  expect(resolveLimits({profile:'unbounded'}).versions.historyDepth).toBeNull();
  expect(resolveLimits({profile:'free',overrides:{sessions:{liveGuestCap:2,onGuestCapacity:'deny'}}}).sessions.liveGuestCap).toBe(2);
  expect(resolveLimits(defaults.limits).logging.password_failure).toEqual({enabled:true,sampling:1,retentionDays:180,perWindow:null});
  expect(resolveLimits(defaults.limits).logging.session_failure.enabled).toBe(false);
});
for(const [key,value] of  ([['enabled',false],['sampling',0.5],['retentionDays',30],['perWindow',20]] as Array<[string, boolean | number]>))
  test('limits: reject weakening mandatory '+key,()=>expect(()=>resolveLimits({profile:'free',overrides:{logging:{mandatory:{[key]:value}}}})).toThrow(ConfigurationError));
test('limits: reject unknown, invalid, oversized and unsafe maintenance values',()=>{
  for(const overrides of [{wat:1},{sessions:{liveGuestCap:0}},{logging:{guest_visit:{sampling:2}}},{sessions:{onGuestCapacity:'ignore'}},
    {sessions:{opportunisticCleanupBatch:51}},{logging:{maintenance:{batchSize:501}}},{logging:{maintenance:{lockTimeoutMs:1000}}}])
    expect(()=>resolveLimits({profile:'free',overrides})).toThrow();
  const config=structuredClone(defaults); (config as import('../helpers/runtime.ts').MalformedInput<typeof config>).logging.retentionDays=30;expect(()=>validateConfig(config)).toThrow();
});
test('classification: IT precedence, fixed mutations and independent failures',()=>{
  for(const kind of ['authentication','account_mutation','post_mutation','module_mutation','maintenance','it_action'])expect(classifyEvent(kind)).toBe('mandatory');
  for(const kind of ['guest_visit','permission_denial','read','password_failure','session_failure','application_error']){
    expect(classifyEvent(kind)).toBe('limitable');expect(classifyEvent(kind,'IT')).toBe('mandatory');
  }
  expect(()=>classifyEvent('unknown')).toThrow();
});
test('tokens: canonical 256-bit random tokens and digest-only identifiers',async()=>{
  const first=newSessionToken(),second=newSessionToken();
  expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);expect(first).not.toBe(second);
  expect(await sessionDigest(first)).toMatch(/^[0-9a-f]{64}$/);
  expect(await sessionDigest(first)).not.toContain(first);
  for(const token of ['', 'a'.repeat(42), 'A'.repeat(42)+'B', null])await expect(sessionDigest(token)).rejects.toThrow(SessionError);
});
test('CSRF: session binding, secret rotation, malformed and wrong signatures',async()=>{
  const id=await sessionDigest(newSessionToken()),other=await sessionDigest(newSessionToken()),key=await csrfKey(secret),value=await csrfToken(key,id);
  expect(await verifyCsrf(key,id,value)).toBe(true);expect(await verifyCsrf(key,other,value)).toBe(false);
  expect(await verifyCsrf(await csrfKey(newSessionToken()),id,value)).toBe(false);
  expect(await verifyCsrf(key,id,'invalid')).toBe(false);
  await expect(csrfKey('not-a-secret')).rejects.toThrow(ConfigurationError);
});
test('cookies: host prefix, expiry, clear and explicit localhost exception',()=>{
  const now=Date.now(),session={idleExpiresAt:new Date(now+10000),absoluteExpiresAt:new Date(now+20000)};
  const header=cookieHeader(newSessionToken(),session,defaults.session,{now});
  expect(header).toContain('__Host-dovetail_session=');expect(header).toContain('; Secure');expect(header).toContain('; Path=/');expect(header).not.toContain('Domain');
  expect(header).toContain('Max-Age=10');expect(cookieHeader(null,null,defaults.session)).toContain('Max-Age=0');
  const config=structuredClone(defaults.session);config.cookie={...config.cookie,name:'dovetail_session',secure:false};config.development.insecureLocalhost=true;
  expect(cookieHeader(newSessionToken(),session,config,{mode:'development',origin:'http://localhost:3000',now})).not.toContain('; Secure');
  for(const ctx of [{mode:'production',origin:'http://localhost'},{mode:'development',origin:'http://evil.test'}])
    expect(()=>cookieHeader(newSessionToken(),session,config,ctx)).toThrow(ConfigurationError);
});
test('credentials: reject duplicates, mixed modes and malformed headers',()=>{
  const token=newSessionToken(),name=defaults.session.cookie.name;

  const request=(headers: HeadersInit)=>new Request('https://example.test/',{headers});
  expect(readCredentials(request({cookie:name+'='+token}),defaults.session)).toBe(token);
  for(const headers of [{cookie:name+'='+token+'; '+name+'='+token},{cookie:name+'='+token,authorization:'Bearer '+token},{authorization:'Bearer '+token},{cookie:name+'=invalid'}])
    expect(()=>readCredentials(request( (headers as HeadersInit)),defaults.session)).toThrow(SessionError);

  const headerConfig: import('../../core/lib/validate.ts').SessionConfig={...defaults.session,transport:'header'};
  expect(readCredentials(request({authorization:'Bearer '+token}),headerConfig)).toBe(token);
  expect(()=>readCredentials(request({authorization:'Bearer '+token+', Bearer '+token}),headerConfig)).toThrow(SessionError);
});
test('hooks: failure and timeout continue, diagnostics hide messages',async()=>{
  const reports= ([] as import('../../core/logging/hooks.ts').HookFailure[]),calls= ([] as string[]);

  const config: Pick<import('../../core/lib/validate.ts').LoggingConfig, 'hookTimeoutMs' | 'hooks'>={hookTimeoutMs:10,hooks:[
    ()=>{throw new Error('DO-NOT-LOG-THIS')},
    {handler:async(_,{signal})=>{await new Promise(resolve=>setTimeout(resolve,30));expect(signal.aborted).toBe(true);return},timeoutMs:5},
    ()=>{calls.push('continued');return},
  ]};
  await dispatchHooks([ (Object.freeze({id:'1'}) as import('../../core/logging/hooks.ts').HookEvent)],config,{report:value=>reports.push(value)});
  await new Promise(resolve=>setTimeout(resolve,35));
  expect(calls).toEqual(['continued']);
  expect(reports.map(row=>row.reason)).toEqual(['failure','timeout']);expect(JSON.stringify(reports)).not.toContain('DO-NOT');
  const warning=console.warn,diagnostics= ([] as unknown[][]);
  try{console.warn=(...args)=>diagnostics.push(args);await dispatchHooks([ ({id:'probe'} as import('../../core/logging/hooks.ts').HookEvent)],{hookTimeoutMs:10,hooks:[()=>{throw new Error('hidden failure')}]});}
  finally{console.warn=warning;}
  expect(diagnostics[0][1]).toEqual({eventId:'probe',hookIndex:0,reason:'failure'});expect(JSON.stringify(diagnostics)).not.toContain('hidden failure');
});
test('logger: hooks follow commit; event policies preserve mandatory audits',async function loggerPolicies(): Promise<void> {
  try {
  const config=structuredClone(defaults),calls= ([] as string[]),rows= ([] as unknown[][]);
  config.logging.hooks=[event=>{expect(Object.isFrozen(event)).toBe(true);calls.push('hook')}];
  const database= ( ({

    async transaction(callback: (tx: {execute(sql: string, args: unknown[]): Promise<{id: string}[]>}) => Promise<unknown>){
    const result=await callback({execute:async(_sql,args)=>{rows.push(args);return [{id:'1'}]}});
    calls.push('commit');return result;
  }} as unknown) as import('../../core/lib/db.ts').Database);
  const logger=createLogger({database,config,random:()=>0.9});

  const base: Omit<import('../../core/logging/logger.ts').LoggerEvent, 'kind'>={actorUid:'actor',action:'updated',outcome:'success'};
  expect(await logger.record({...base,kind:'guest_visit'})).toBeNull();
  expect(rows).toHaveLength(0);
  calls.length=0;await logger.record({...base,kind:'account_mutation'});expect(calls).toEqual(['commit','hook']);
  calls.length=0;await expect(logger.transaction(async tx=>{await tx.audit({...base,kind:'post_mutation'});throw new Error('rollback')})).rejects.toThrow();
  expect(calls).toEqual([]);
  await logger.record({...base,kind:'password_failure',outcome:'denied'});
  expect( (rows.at(-1) as unknown[]).slice(7,9)).toEqual(['limitable','password_failure']);
  for (const [guestEnabled, denialEnabled] of [[false, true], [true, false], [false, false], [true, true]] as const) {
    const policyConfig=structuredClone(defaults);
    policyConfig.limits.overrides={logging:{guest_visit:{enabled:guestEnabled,sampling:1},permission_denial:{enabled:denialEnabled}}};
    const policyLogger=createLogger({database,config:policyConfig});
    expect(await policyLogger.record({...base,kind:'guest_visit'}) !== null).toBe(guestEnabled);
    expect(await policyLogger.record({...base,kind:'permission_denial'}) !== null).toBe(denialEnabled);
    await policyLogger.record({...base,kind:'permission_denial',actorRole:'IT'});
    expect( (rows.at(-1) as unknown[]).slice(7,9)).toEqual(['mandatory','it_action']);
    await policyLogger.record({...base,kind:'module_mutation'});
    expect( (rows.at(-1) as unknown[]).slice(7,9)).toEqual(['mandatory','module_mutation']);
  }
  await expect(logger.record( ({...base,kind:'account_mutation',password:'secret'} as import('../../core/logging/logger.ts').LoggerEvent))).rejects.toThrow();
  } catch (error) { throw error; }
});
test('bridge: anonymous fallback is public GET/HEAD only and creates no CSRF token/cookie',async()=>{
  let created=0;
  const sessions= ( ({async issueGuest(){created++;return {kind:'anonymous',actor:null,session:null}},async validate(){throw new SessionError('bad')}} as unknown) as Pick<import('../../core/session/session-manager.ts').SessionManager, 'validate' | 'issueGuest'>);
  const bridge=createSessionBridge({sessions,config:defaults,secret});
  const result=await bridge(new Request('https://example.test/'),{publicAccess:true,clientIp:'trusted-ip'});
  expect(result.actor).toBeNull();expect(result.session).toBeNull();expect(result.csrfToken).toBeNull();expect(result.cookies).toEqual([]);
  expect(result.context.ip).toBe('trusted-ip');
  for(const [method,publicAccess] of  ([['POST',true],['GET',false]] as Array<[string, boolean]>))await expect(bridge(new Request('https://example.test/',{method}),{publicAccess})).rejects.toThrow(SessionError);
  await expect(bridge(new Request('https://example.test/',{headers:{cookie:defaults.session.cookie.name+'='+newSessionToken()}}),{publicAccess:true})).rejects.toThrow(SessionError);
  expect(created).toBe(1);
});
test('bridge: cookie CSRF required on unsafe authenticated requests; header mode is independent',async()=>{
  const token=newSessionToken(),id=await sessionDigest(token);
  const sessions= ( ({async validate(){return {kind:'session',actor:{uid:'member'},session:{id}}}} as unknown) as Pick<import('../../core/session/session-manager.ts').SessionManager, 'validate' | 'issueGuest'>);
  const bridge=createSessionBridge({sessions,config:defaults,secret});

  const headers: Record<string, string>={cookie:defaults.session.cookie.name+'='+token};
  await expect(bridge(new Request('https://example.test/',{method:'POST',headers}))).rejects.toThrow(CsrfError);
  headers['x-csrf-token']=await csrfToken(await csrfKey(secret),id);
  expect( ((await bridge(new Request('https://example.test/',{method:'POST',headers}))).actor as import('../../core/session/session-manager.ts').SessionActor).uid).toBe('member');
  const config=structuredClone(defaults);config.session.transport='header';
  const headerBridge=createSessionBridge({sessions,config});
  expect((await headerBridge(new Request('https://example.test/',{method:'POST',headers:{authorization:'Bearer '+token}}))).csrfToken).toBeNull();
});
compatibilityTest('Bun and Node Web Crypto agree on session digests and CSRF',async()=>{
  const code=`import {sessionDigest,csrfKey,csrfToken,verifyCsrf} from './core/session/tokens.ts';const id=await sessionDigest('A'.repeat(43));const key=await csrfKey('A'.repeat(43));const token=await csrfToken(key,id);console.log(JSON.stringify({id,token,verified:await verifyCsrf(key,id,token)}));`;
  const child=spawnSync('node',['--input-type=module','-e',code],{cwd:new URL('../../',import.meta.url),encoding:'utf8'});
  expect(child.status).toBe(0);
  const result=JSON.parse(child.stdout) as CryptoProbeResult,id=await sessionDigest(secret),key=await csrfKey(secret);
  expect(result.id).toBe(id);expect(result.token).toBe(await csrfToken(key,id));expect(await verifyCsrf(key,id,result.token)).toBe(true);expect(result.verified).toBe(true);
});

interface CryptoProbeResult { id: string; token: string; verified: boolean; }
