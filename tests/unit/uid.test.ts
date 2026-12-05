// Tier 1: injected counters/dates; no database or network is needed.
import { test, expect } from 'bun:test';
import config from '../../config/uid.config.ts';
import { createUidGenerator } from '../../core/uid/generator.ts';
import { createPostUid } from '../../core/uid/post-uid.ts';
import { allocateCounter } from '../../core/uid/counter.ts';

function fixture(options: Partial<import('../../core/uid/generator.ts').UidGeneratorOptions> & {values?: Partial<Record<import('../../core/uid/counter.ts').CounterName, bigint>>}={}) {
  const values = {account:0n,guest:0n,post:0n,...options.values};

  const counter: import('../../core/uid/counter.ts').CounterStore = {nextCounter:async name=>++values[name]};
  return {values,counter,uid:createUidGenerator({counter,config,now:()=>new Date('2026-09-01T00:00:00Z'),random:()=>4821,...options})};
}
test('all roles share one persisted-account stream; guests and posts are separate',async()=>{
  const {uid,counter}=fixture();
  expect(await uid.account('IT')).toBe('001-2026-09-0001');
  expect(await uid.account('admin')).toBe('002-2026-09-0002');
  expect(await uid.account('member')).toBe('003-2026-09-0003');
  expect(await uid.account('view-only')).toBe('004-2026-09-4821-0004');
  expect(await uid.guest()).toBe('004-2026-09-9821-0001');
  expect(await createPostUid({creatorUid:'003-2026-09-0003',counter,config})).toBe('003-2026-09-0003::000001');
});
test('letter codes, leading random zeroes and custom widths',async()=>{
  const {uid}=fixture({config:{...config,codes:{...config.codes,member:'MEM'},accountWidth:5},random:()=>7});
  expect(await uid.account('member')).toBe('MEM-2026-09-00001');
  expect(await uid.account('view-only')).toBe('004-2026-09-0007-00002');
  expect(await uid.guest()).toBe('004-2026-09-5007-00001');
});
test('UTC and configured timezone handle a month/year boundary',async()=>{
  const date=()=>new Date('2026-12-31T23:30:00Z');
  expect(await fixture({now:date}).uid.account('member')).toBe('003-2026-12-0001');
  expect(await fixture({now:date,config:{...config,timezone:'Asia/Shanghai'}}).uid.account('member')).toBe('003-2027-01-0001');
});
test('counter widths grow and bigint precision is preserved',async()=>{
  const {uid,counter}=fixture({values:{account:9999n,post:999999n}});
  expect(await uid.account('member')).toBe('003-2026-09-10000');
  expect(await createPostUid({creatorUid:'003-2026-09-10000',counter,config})).toBe('003-2026-09-10000::1000000');
  expect(await fixture({values:{account:9007199254740992n}}).uid.account('IT')).toBe('001-2026-09-9007199254740993');
});
test('invalid roles, dates, randomness and counters are rejected',async()=>{
  const {uid,values}=fixture();
  await expect(uid.account( ('unknown' as import('../../core/lib/validate.ts').Role))).rejects.toThrow(); expect(values.account).toBe(0n);
  await expect(fixture({now:()=>new Date('bad')}).uid.guest()).rejects.toThrow();
  await expect(fixture({random:()=>10000}).uid.guest()).rejects.toThrow();
  await expect(allocateCounter( ( ({nextCounter:async()=>1} as unknown) as import('../../core/uid/counter.ts').CounterStore),'account')).rejects.toThrow();
  await expect(allocateCounter({nextCounter:async()=>0n},'account')).rejects.toThrow();
  await expect(allocateCounter( ({} as import('../../core/uid/counter.ts').CounterStore), ('unknown' as import('../../core/uid/counter.ts').CounterName))).rejects.toThrow();
  await expect(createPostUid({creatorUid:'not-a-uid',counter: ({} as import('../../core/uid/counter.ts').CounterStore),config})).rejects.toThrow();
});
test('default randomness produces a four-digit guest component',async()=>{
  const {uid}=fixture({random:undefined});
  expect(await uid.guest()).toMatch(/^004-2026-09-[5-9]\d{3}-0001$/);
});
test('matching account/guest counters and random draws cannot collide',async()=>{
  for (const random of [()=>0,()=>4999]) {
    const {uid}=fixture({random});
    const account=await uid.account('view-only');
    const guest=await uid.guest();
    expect(account).not.toBe(guest);
    expect(account).toMatch(/^004-2026-09-[0-4]\d{3}-0001$/);
    expect(guest).toMatch(/^004-2026-09-[5-9]\d{3}-0001$/);
  }
  await expect(fixture({random:()=>5000}).uid.guest()).rejects.toThrow();
});
