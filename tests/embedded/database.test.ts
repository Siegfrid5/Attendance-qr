// Tier 2: real SQL semantics, offline, using the production migration files.
import { test, expect } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { runDatabaseContract } from '../../adapters/contract-tests/database.contract.ts';
test('embedded Postgres: migrations, IT protection, logs, counters and RLS', async () => {
  const db = await createEmbeddedAdapter({schema:'dovetail_embedded'});
  try {
    await runDatabaseContract(db);
    expect(await  (db.execute("SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'") as Promise<Array<{"relname": string}>>)).toEqual([]);
  } finally { await db.close(); }
}, 30000);
