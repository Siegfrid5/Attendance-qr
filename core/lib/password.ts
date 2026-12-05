// One hashing boundary: Bun native first, optional Node native fallback, never browser code.
import type { Options as NativeOptions } from '@node-rs/argon2';
import { ConfigurationError, InputValidationError, PasswordError } from '../errors/index.ts';
const DEFAULT_POLICY = Object.freeze({ minimumLength: 12, maximumBytes: 1024, memoryCost: 65536, timeCost: 2 });
function validPassword(password: unknown, policy: PasswordPolicy): password is string {
  return typeof password === 'string' && password.isWellFormed()
    && new TextEncoder().encode(password).length <= policy.maximumBytes;
}
export function validatePassword(password: unknown, policy: PasswordPolicy = DEFAULT_POLICY): asserts password is string {
  if (!validPassword(password, policy) || [...password].length < policy.minimumLength)
    throw new InputValidationError('Password does not meet configured length policy');
}
function parameters(hash: unknown) {
  if (typeof hash !== 'string') return null;
  const match = /^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(hash);
  if (!match) return null;
  try {
    const [version, memoryCost, timeCost, parallelism] = match.slice(1, 5).map(Number);
    const saltLength = atob(match[5]).length, outputLength = atob(match[6]).length;
    if (![version, memoryCost, timeCost, parallelism].every(Number.isSafeInteger)
      || memoryCost < 8 * parallelism || timeCost < 1 || parallelism < 1 || saltLength < 8 || outputLength < 4) return null;
    return { version, memoryCost, timeCost, parallelism, saltLength, outputLength };
  } catch { return null; }
}
export function needsRehash(hash: unknown, policy: RehashPolicy = DEFAULT_POLICY) {
  const value = parameters(hash);
  return !value || value.version !== 19 || value.memoryCost !== policy.memoryCost
    || value.timeCost !== policy.timeCost || value.parallelism !== 1 || value.saltLength < 16 || value.outputLength !== 32;
}
async function backend(): Promise<PasswordBackend> {
  if (globalThis.Bun?.password) return globalThis.Bun.password;
  try {
    const native = await import('@node-rs/argon2');
    return {
      // The package exports these objects at runtime but declares ambient const enums.
      hash: (password: string, options: HashOptions) => native.hash(password, { algorithm: (native as unknown as { Algorithm: { Argon2id: NonNullable<NativeOptions['algorithm']> } }).Algorithm.Argon2id,
        version: (native as unknown as { Version: { V0x13: NonNullable<NativeOptions['version']> } }).Version.V0x13, memoryCost: options.memoryCost, timeCost: options.timeCost, parallelism: 1, outputLen: 32 }),
      verify: (password: string, hash: string) => native.verify(hash, password),
    };
  } catch (cause) {
    throw new ConfigurationError('Node password hashing requires optional @node-rs/argon2; install dependencies without omitting optional packages.', { cause });
  }
}
export async function hashPassword(password: string, policy: PasswordPolicy = DEFAULT_POLICY) {
  validatePassword(password, policy);
  const engine = await backend();
  try { return await engine.hash(password, { algorithm: 'argon2id', memoryCost: policy.memoryCost, timeCost: policy.timeCost }); }
  catch (cause) { throw new PasswordError('Password hashing failed', { cause }); }
}
export async function verifyPassword(password: unknown, hash: string, policy: PasswordPolicy = DEFAULT_POLICY) {
  const value = parameters(hash);
  if (!validPassword(password, policy) || !value || value.version !== 19) return false;
  const engine = await backend();
  try { return await engine.verify(password, hash); }
  catch (cause) { throw new PasswordError('Password verification failed', { cause }); }
}

// Only call after successful verification; a changed new-password minimum must not lock out existing passwords.
export async function rehashVerifiedPassword(password:string,policy:PasswordPolicy){
 if(!validPassword(password,policy))throw new InputValidationError('Password does not meet configured length policy');
 return hashPassword(password,{...policy,minimumLength:1});
}
export interface RehashPolicy { memoryCost: number; timeCost: number; }
export interface PasswordPolicy extends RehashPolicy { minimumLength: number; maximumBytes: number; }
export interface HashOptions extends RehashPolicy { algorithm: 'argon2id'; }
export interface PasswordBackend {
  hash(password: string, options: HashOptions): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}
