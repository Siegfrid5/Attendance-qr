// Shared Phase 5 contracts require reachable real Postgres in CI.
import { test } from 'bun:test';
import { withPostgresSchema } from '../helpers/postgres.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
import { authenticationContracts } from '../../adapters/contract-tests/auth.contract.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw Error('CI REQUIRES TEST_DATABASE_URL: Phase 5');
if (!url)
    console.warn('*** PHASE 5 REAL POSTGRES SKIPPED: TEST_DATABASE_URL is unset. ***');
for (const [name, contract] of authenticationContracts)
    (url ? test : test.skip)('real Phase 5: ' + name, () => withPostgresSchema(url!, 'dovetail_phase5_', contract), postgresTestTimeout);
