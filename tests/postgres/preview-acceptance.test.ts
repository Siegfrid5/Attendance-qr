// Local/CI Postgres verifies the same isolated role lifecycle; never silently skip in CI.
import { test } from 'bun:test';
import { createPostgresAdapter } from '../../adapters/database/postgres.adapter.ts';
import { runPreviewFixtureContract } from '../../adapters/contract-tests/preview-acceptance.contract.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && (process.env.CI === 'true' || process.env.CI === '1'))
    throw Error('CI REQUIRES TEST_DATABASE_URL: real Postgres tests cannot be skipped.');
if (!url)
    console.warn('*** REAL PREVIEW FIXTURE TESTS SKIPPED: TEST_DATABASE_URL is unset; CI requires this tier. ***');
for (const fail of [false, true])
    (url ? test : test.skip)('real preview fixture ' + (fail ? 'interrupted migration recovery' : 'isolated runtime and owner cleanup'), async () => {
        const db = createPostgresAdapter({ url: url! });
        try {
            await runPreviewFixtureContract(db, fail);
        }
        finally {
            await db.close();
        }
    }, postgresTestTimeout);
