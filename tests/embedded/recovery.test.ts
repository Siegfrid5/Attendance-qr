// Phase 6 shared contracts preserve actual migrations and explicit real-tier admission.
import { test } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { recoveryContracts } from '../../adapters/contract-tests/recovery.contract.ts';
for (const [name, run] of recoveryContracts)
    test('embedded Phase 6: ' + name, async () => {
        const db = await createEmbeddedAdapter({ schema: 'dovetail_phase6' });
        try {
            await run(db);
        }
        finally {
            await db.close();
        }
    }, 30000);
