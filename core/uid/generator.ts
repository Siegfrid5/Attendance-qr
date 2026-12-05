// Compose the configurable formatter with injected dates and atomic storage.
import type { CounterStore, CounterName } from './counter.ts';
import type { UidConfig, Role } from '../lib/validate.ts';
import { allocateCounter } from './counter.ts';
import { formatAccountUid } from './strategies/default.ts';
import { InvalidUidError } from '../errors/index.ts';
function randomHalfRange() {
  const values = new Uint32Array(1);
  const range = 5000;
  const limit = 2 ** 32 - (2 ** 32 % range); // Rejection sampling avoids modulo bias.
  do { crypto.getRandomValues(values); } while (values[0] >= limit);
  return values[0] % range;
}
export function createUidGenerator({ counter, config, now = () => new Date(), random = randomHalfRange }: UidGeneratorOptions): UidGenerator {
  if (config.strategy !== 'default') throw new InvalidUidError('UID strategy is not implemented');
  async function generate(role: Role, name: CounterName) {
    if (!Object.hasOwn(config.codes, role)) throw new InvalidUidError('Unknown role');
    const date = now();
    let randomValue;
    if (role === 'view-only') {
      const draw = random();
      if (!Number.isInteger(draw) || draw < 0 || draw >= 5000) throw new InvalidUidError('Random source must return an integer from 0 through 4999');
      // Disjoint ranges prevent account/guest collisions despite separate counters.
      randomValue = draw + (name === 'guest' ? 5000 : 0);
    }
    // Validate before consuming an allocation.
    formatAccountUid({ role, value: 1n, date, config, random: randomValue });
    return formatAccountUid({ role, value: await allocateCounter(counter, name), date, config, random: randomValue });
  }
  return { account: role => generate(role, 'account'), guest: () => generate('view-only', 'guest') };
}

export interface UidGeneratorOptions {
  counter: CounterStore; config: UidConfig; now?: () => Date; random?: () => number;
}
export interface UidGenerator { account(role: Role): Promise<string>; guest(): Promise<string>; }
