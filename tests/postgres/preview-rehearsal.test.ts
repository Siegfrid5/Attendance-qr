// The real tier remains mandatory in CI and never adopts an application schema.
import { test } from 'bun:test';
import { withPostgresSchema } from '../helpers/postgres.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
import { rehearsalContracts } from '../../adapters/contract-tests/preview-rehearsal.contract.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw Error('CI REQUIRES TEST_DATABASE_URL: rehearsal contracts');
if (!url)
    console.warn('*** REAL REHEARSAL CONTRACTS SKIPPED: TEST_DATABASE_URL is unset. ***');
for (const [name, run] of rehearsalContracts)
    (url ? test : test.skip)('real rehearsal: ' + name, () => withPostgresSchema(url!, 'dovetail_rehearsal_', run), postgresTestTimeout);
