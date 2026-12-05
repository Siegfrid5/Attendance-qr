// Tier 1: actual cross-runtime hashing; temporary files contain only library code.
import { test, expect } from 'bun:test';
import { hashPassword, verifyPassword, needsRehash, validatePassword } from '../../core/auth/password.ts';
import { InputValidationError } from '../../core/errors/index.ts';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const password='phase-two-fixture';
const hasNode=spawnSync('node',['--version'],{encoding:'utf8'}).status===0;
if(!hasNode && process.env.CI==='true')throw new Error('CI requires Node for password compatibility tests');
if(!hasNode)console.warn('\n*** NODE PASSWORD COMPATIBILITY TESTS SKIPPED: install Node 22.20.0 to verify the optional backend. ***\n');
const compatibilityTest=hasNode?test:test.skip;

const node = <Result>(code: string,input: unknown,cwd: string=root): Result => {
  const result=spawnSync('node',['--input-type=module','-e',code],{cwd,input:JSON.stringify(input),encoding:'utf8'});
  if(result.status!==0)throw new Error('Node compatibility probe failed: '+result.stderr);
  return JSON.parse(result.stdout) as Result;
};
test('Argon2id salts, verification and rehash costs',async()=>{
  const hash=await hashPassword(password), second=await hashPassword(password);
  expect(hash.startsWith('$argon2id$v=19$m=65536,t=2,p=1$')).toBe(true);
  expect(hash).not.toBe(second);
  expect(await verifyPassword(password,hash)).toBe(true);
  expect(await verifyPassword('wrong-fixture',hash)).toBe(false);
  expect(needsRehash(hash)).toBe(false);
  expect(needsRehash(hash,{memoryCost:65536,timeCost:3})).toBe(true);
  expect(needsRehash('$argon2id$fixture')).toBe(true);
  expect(await verifyPassword(password,'$argon2id$fixture')).toBe(false);
  expect(await verifyPassword(password,'$2b$invalid')).toBe(false);
});
test('password policy preserves whitespace and checks UTF-8 bytes',async()=>{
  for(const input of ['short',42,'😀'.repeat(257),'\uD800'.repeat(12)])expect(()=>validatePassword(input)).toThrow(InputValidationError);
  expect(()=>validatePassword('😀'.repeat(12))).not.toThrow();
  const spaced='  fixture-password  ', hash=await hashPassword(spaced);
  expect(await verifyPassword(spaced,hash)).toBe(true);
  expect(await verifyPassword(spaced.trim(),hash)).toBe(false);
});
compatibilityTest('Bun and Node verify each other with matching costs',async()=>{
  const hash=await hashPassword(password);
  const result=node<PasswordInteropResult>(`import {readFileSync} from 'node:fs';const p=await import('./core/lib/password.ts');const v=JSON.parse(readFileSync(0,'utf8'));console.log(JSON.stringify({verified:await p.verifyPassword(v.password,v.hash),hash:await p.hashPassword(v.password)}));`,{password,hash});
  expect(result.verified).toBe(true);
  expect(await verifyPassword(password,result.hash)).toBe(true);
  expect(needsRehash(result.hash)).toBe(false);
});
compatibilityTest('Bun needs no optional package; missing Node backend gives clear error',async()=>{
  const temporary=await mkdtemp(join(tmpdir(),'dovetail-password-'));
  if(!resolve(temporary).startsWith(resolve(tmpdir())+sep+'dovetail-password-'))throw new Error('Unsafe temporary path');
  try{
    await mkdir(join(temporary,'core/lib'),{recursive:true});
    await mkdir(join(temporary,'core/errors'),{recursive:true});
    await copyFile(join(root,'core/lib/password.ts'),join(temporary,'core/lib/password.ts'));
    await copyFile(join(root,'core/errors/index.ts'),join(temporary,'core/errors/index.ts'));
    await writeFile(join(temporary,'package.json'),'{"type":"module"}');
    const moduleUrl=pathToFileURL(join(temporary,'core/lib/password.ts')).href;
    const bun=spawnSync(process.execPath,['-e',`const p=await import(${JSON.stringify(moduleUrl)});const h=await p.hashPassword('phase-two-fixture');console.log(JSON.stringify({verified:await p.verifyPassword('phase-two-fixture',h)}));`],{cwd:temporary,encoding:'utf8'});
    expect(bun.status).toBe(0);
    expect((JSON.parse(bun.stdout) as VerificationResult).verified).toBe(true);
    const result=node<MissingBackendResult>(`const p=await import(${JSON.stringify(moduleUrl)});try{await p.hashPassword('phase-two-fixture');console.log('{}')}catch(e){console.log(JSON.stringify({name:e.name,message:e.message}))}`,{},temporary);
    expect(result.name).toBe('ConfigurationError');
    expect(result.message).toContain('optional @node-rs/argon2');
  }finally{await rm(temporary,{recursive:true,force:true});}
});

interface VerificationResult { verified: boolean; }
interface PasswordInteropResult extends VerificationResult { hash: string; }
interface MissingBackendResult { name: string; message: string; }
