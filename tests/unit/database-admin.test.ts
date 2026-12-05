// Pure owner-tool contracts: diagnostics and receipts never contain credentials.
import {test,expect} from 'bun:test';
import type {Database,DatabaseTransaction,DatabaseOrm} from '../../core/lib/db.ts';
import {assertRoleControl,createControlledRole,parseReceipt,endpointIdentity,provisionRuntime} from '../../scripts/database-admin.ts';
import type {RecoveryReceipt} from '../../scripts/database-admin.ts';
import {spawnSync} from 'node:child_process';
function database(authority={canCreate:true,admin:true,canSet:true,inherits:false}){
  const calls: string[]=[];let committed=false;
  const execute=async <Row extends object>(query: string): Promise<Row[]>=>{
    calls.push(query);
    const rows=query==='SELECT current_user AS administrator'?[{administrator:'persistent_owner'}]
      :query.includes(' AS admin FROM pg_auth_members')?[{admin:true}]
      :query.includes(' AS "canCreate"')?[authority]
      :query.startsWith('SELECT oid')?[{oid:123}]:[];
    return rows as unknown as Row[];
  };
  const tx: DatabaseTransaction={execute,db:{} as DatabaseOrm,nextCounter:async()=>0n};
  const db: Database={execute,nextCounter:tx.nextCounter,transaction:async callback=>{const result=await callback(tx);committed=true;return result;}};
  return {db,calls,committed:()=>committed};
}
test('owner provisioning verifies cleanup authority before commit and receipt persistence',async()=>{
  const sample=database();let recorded=false;
  const role=await createControlledRole(sample.db,'dovetail_child','NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS','temporary_owner',()=>{
    expect(sample.committed()).toBe(false);expect(sample.calls.some(query=>query.includes(' AS "canCreate"'))).toBe(true);recorded=true;
  });
  expect(role).toEqual({name:'dovetail_child',oid:123});expect(recorded).toBe(true);expect(sample.committed()).toBe(true);
});
test('owner provisioning rejects missing ADMIN, SET, CREATEROLE and inherited rights',async()=>{
  for(const bad of [{canCreate:false,admin:true,canSet:true,inherits:false},{canCreate:true,admin:false,canSet:true,inherits:false},
    {canCreate:true,admin:true,canSet:false,inherits:false},{canCreate:true,admin:true,canSet:true,inherits:true}]){
    const sample=database(bad);let recorded=false;
    await expect(createControlledRole(sample.db,'dovetail_child','NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',undefined,()=>{recorded=true;})).rejects.toThrow('Owner control missing');
    expect(sample.committed()).toBe(false);expect(recorded).toBe(false);
    await expect(assertRoleControl(sample.db,'dovetail_child','persistent_owner')).rejects.toThrow('ADMIN TRUE');
  }
});
test('owner provisioning refuses unsafe identifiers and executable role options',async()=>{
  const sample=database();
  await expect(createControlledRole(sample.db,'bad;role','NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS')).rejects.toThrow('Invalid controlled');
  await expect(createControlledRole(sample.db,'dovetail_child','SUPERUSER')).rejects.toThrow('Invalid controlled');
  expect(sample.calls).toHaveLength(0);
});
function receipt(): RecoveryReceipt{return {version:1,id:'test',status:'pending',target:{endpoint:'localhost:5433/test',databaseName:'test',databaseOid:1,administrator:'owner',administratorOid:2,sessionUser:'owner',serverVersion:'17.11',superuser:false,createRole:true},roles:[{name:'dovetail_child',oid:3}],schemas:[]};}
test('recovery receipts validate unique identities and reject unrelated objects',()=>{
  const valid=receipt();expect(parseReceipt(valid)).toBe(valid);
  expect(()=>parseReceipt({...valid,roles:[{name:'supabase_admin',oid:3}]})).toThrow('Invalid recovery object');
  expect(()=>parseReceipt({...valid,roles:[...valid.roles,...valid.roles]})).toThrow('Duplicate recovery');
  expect(()=>parseReceipt({...valid,roles:[{name:'dovetail_child',oid:0}]})).toThrow('Invalid recovery object');
  expect(()=>parseReceipt({...valid,target:undefined})).toThrow('Invalid recovery receipt');
});
test('endpoint identity strips user, password and query credentials',()=>{
  const endpoint=endpointIdentity('postgres://example:private-value@localhost:5433/test?secret=private-value');
  expect(endpoint).toBe('localhost:5433/test');expect(endpoint).not.toContain('private-value');
});
test('runtime provisioning validates secrets before issuing SQL',async()=>{
  const sample=database();
  await expect(provisionRuntime(sample.db,'short')).rejects.toThrow('Runtime password must contain');
  expect(sample.calls).toHaveLength(0);
});
test('owner Bun CLI requires direct credentials',()=>{
  const env={...process.env};for(const key of Object.keys(env))if(/DATABASE|PASSWORD|TOKEN|SECRET|^CI$/i.test(key))delete env[key];
  const missing=spawnSync(process.execPath,['--no-env-file','scripts/database-admin.ts','check'],{env,encoding:'utf8'});
  expect(missing.status).toBe(1);expect(missing.stderr).toContain('DATABASE_URL_DIRECT is required');
});
const hasNode=spawnSync('node',['--version']).status===0;
test('installation owner entrypoints pass the selected schema before any SQL', (): void => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/DATABASE|PASSWORD|TOKEN|SECRET|^IT_|^CI$/i.test(key)) delete env[key];
  env.DATABASE_URL_DIRECT = 'postgres://unused.invalid/test';
  for (const schema of ['audit_selected_schema', undefined]) {
    for (const [file, args] of [['migrate', []], ['maintenance', ['sessions', '--apply', '--actor=fixture']], ['database-admin', ['grant-runtime']]] as const) {
      const code = `import {mock} from 'bun:test'; import {resolve} from 'node:path';
        mock.module('./adapters/database/postgres.adapter.ts', () => ({createPostgresAdapter(options: {schema?: string}): never {
          console.log(options.schema); throw new Error('Stopped before connection');
        }}));
        process.argv=[process.execPath,resolve(${JSON.stringify('scripts/' + file + '.ts')}),...${JSON.stringify(args)}];
        await import(${JSON.stringify('./scripts/' + file + '.ts')});`;
      const result = spawnSync(process.execPath, ['--no-env-file', '--eval', code], { env: { ...env, ...(schema ? { DOVETAIL_DATABASE_SCHEMA: schema } : {}) }, encoding: 'utf8', timeout: 10000 });
      if (result.error) throw result.error;
      expect(result.status).toBe(1);
      expect(result.stdout.trim()).toBe(schema ?? 'public');
    }
  }
});
if(!hasNode&&process.env.CI==='true')throw new Error('CI requires Node for native owner imports');
if(!hasNode)console.warn('*** NODE OWNER IMPORT CHECK SKIPPED: Node is unavailable locally; CI requires it. ***');
(hasNode?test:test.skip)('native Node owner imports do not execute commands',()=>{
  const env={...process.env};for(const key of Object.keys(env))if(/DATABASE|PASSWORD|TOKEN|SECRET|^CI$/i.test(key))delete env[key];
  const imported=spawnSync('node',['--input-type=module','-e',"await import('./scripts/database-admin.ts')"],{env,encoding:'utf8'});
  expect(imported.status).toBe(0);expect(imported.stdout).toBe('');expect(imported.stderr).toBe('');
});
