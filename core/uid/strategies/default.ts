// Format only; callers supply persisted counters and a date.
import type { Role, UidConfig } from '../../lib/validate.ts';
import { InvalidUidError } from '../../errors/index.ts';
export function formatAccountUid({ role, value, date, config, random }: { role: Role; value: bigint; date: Date; config: UidConfig; random?: number }) {
  const code = config.codes[role];
  if (!code) throw new InvalidUidError('Unknown role');
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new InvalidUidError('Invalid UID date');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  const year = parts.find(part => part.type === 'year')!.value.padStart(4, '0');
  const month = parts.find(part => part.type === 'month')!.value;
  const suffix = value.toString().padStart(config.accountWidth, '0');
  if (role !== 'view-only') return `${code}-${year}-${month}-${suffix}`;
  if (!Number.isInteger(random) || random! < 0 || random! > 9999) throw new InvalidUidError('Guest random value must be between 0 and 9999');
  return `${code}-${year}-${month}-${String(random).padStart(4, '0')}-${suffix}`;
}
