// Atomic storage is supplied by an adapter. No memory counter in production.
import { InvalidUidError } from '../errors/index.ts';
export async function allocateCounter(store: CounterStore, name: CounterName) {
  if (!['account', 'guest', 'post'].includes(name)) throw new InvalidUidError('Unknown counter');
  const value = await store.nextCounter(name);
  if (typeof value !== 'bigint' || value < 1n) throw new InvalidUidError('Counter must return a positive bigint');
  return value;
}

export type CounterName = 'account' | 'guest' | 'post';
export interface CounterStore { nextCounter(name: CounterName): bigint | Promise<bigint>; }
