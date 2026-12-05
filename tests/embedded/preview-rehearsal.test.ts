// Shared rehearsal contracts execute actual migrations in disposable embedded instances.
import { test } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { rehearsalContracts } from '../../adapters/contract-tests/preview-rehearsal.contract.ts';
for (const [name, run] of rehearsalContracts)
    test('rehearsal: ' + name, async () => { const database = await createEmbeddedAdapter(); try {
        await run(database);
    }
    finally {
        await database.close();
    } }, 30000);
