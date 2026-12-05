// Account validation/projection. Keep credential and bookkeeping fields private.
import type { DovetailConfig, CreateAccountInput, UpdateAccountInput, Role, AccountStatus } from '../lib/validate.ts';
import type { accounts } from '../../db/schema/index.ts';
import { validateAccountInput } from '../lib/validate.ts';
import { validatePassword } from '../lib/password.ts';
import { InputValidationError } from '../errors/index.ts';
export function accountInput(input: unknown, config: DovetailConfig, partial?: false): CreateAccountInput;
export function accountInput(input: unknown, config: DovetailConfig, partial: true): UpdateAccountInput;
export function accountInput(input: unknown, config: DovetailConfig, partial = false) {
  const value = validateAccountInput(input, partial);
  if (value.password !== undefined) validatePassword(value.password, config.roles.password);
  if (value.subset != null && !Object.hasOwn(config.roles.subsets, value.subset)) throw new InputValidationError('Unknown admin subset');
  return value;
}
export function validateAccountState(account: Pick<CreateAccountInput, 'role' | 'subset'>, config: DovetailConfig) {
  if (account.role !== 'admin' && account.subset != null) throw new InputValidationError('Only admins may have a subset');
  if (account.subset != null && !Object.hasOwn(config.roles.subsets, account.subset)) throw new InputValidationError('Unknown admin subset');
}
export function publicAccount(row: AccountRow): PublicAccount {
  return Object.fromEntries((['uid', 'username', 'role', 'subset', 'status', 'createdAt',
    'createdBy', 'lastLoginAt', 'failedAttempts', 'lockedUntil'] as const).map(key => [key, ['createdAt','lastLoginAt','lockedUntil'].includes(key) && row[key] != null ? new Date(row[key] as Date | string) : row[key]])) as PublicAccount;
}

// CHECK constraints establish role/status; raw SQL drivers can return timestamp strings.
export type AccountRow = Omit<typeof accounts.$inferSelect, 'role' | 'status' | 'createdAt' | 'lastLoginAt' | 'lockedUntil'> & {
  role: Role; status: AccountStatus; createdAt: Date | string; lastLoginAt: Date | string | null; lockedUntil: Date | string | null;
};
export type PublicAccount = Omit<AccountRow, 'itCredentialGeneration' | 'itCredentialBinding' | 'lastTotpStep' | 'passwordHash' | 'createdAt' | 'lastLoginAt' | 'lockedUntil'> & {
  createdAt: Date; lastLoginAt: Date | null; lockedUntil: Date | null;
};
