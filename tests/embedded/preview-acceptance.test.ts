// Embedded verification of durable fixture setup, grants and recovery.
import { test } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { runPreviewFixtureContract } from '../../adapters/contract-tests/preview-acceptance.contract.ts';
for (const fail of [false, true])
    test('preview fixture ' + (fail ? 'interrupted migration recovery' : 'isolated runtime and owner cleanup'), async () => {
        const db = await createEmbeddedAdapter();
        try {
            await runPreviewFixtureContract(db, fail);
        }
        finally {
            await db.close();
        }
    }, 30000);
