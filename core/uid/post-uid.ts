// Post identities use one global post counter, independent of account/guest IDs.
import type { CounterStore } from './counter.ts';
import type { UidConfig } from '../lib/validate.ts';
import { allocateCounter } from './counter.ts';
import { InvalidUidError } from '../errors/index.ts';
export async function createPostUid({ creatorUid, counter, config }: { creatorUid: string; counter: CounterStore; config: Pick<UidConfig, 'postWidth'> }) {
  if (typeof creatorUid !== 'string' || !/^(?:[0-9]{3}|[A-Za-z]+)-[0-9]{4}-(?:0[1-9]|1[0-2])-(?:[0-9]{4}-)?[0-9]+$/.test(creatorUid)) throw new InvalidUidError('Invalid creator UID');
  return `${creatorUid}::${(await allocateCounter(counter, 'post')).toString().padStart(config.postWidth, '0')}`;
}
