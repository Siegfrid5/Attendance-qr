// Phase 6 shared contracts preserve actual migrations and explicit real-tier admission.
import { test } from 'bun:test';
import { withPostgresSchema } from '../helpers/postgres.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
import { recoveryContracts } from '../../adapters/contract-tests/recovery.contract.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw Error('CI REQUIRES TEST_DATABASE_URL: Phase 6');
if (!url)
    console.warn('*** PHASE 6 REAL POSTGRES SKIPPED: TEST_DATABASE_URL is unset. ***');
for (const [name, run] of recoveryContracts)
    (url ? test : test.skip)('real Phase 6: ' + name, () => withPostgresSchema(url!, 'dovetail_phase6_', run), postgresTestTimeout);
