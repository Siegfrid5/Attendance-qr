// Shared Phase 5 contracts against actual embedded migrations and restricted privileges.
import { test } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { authenticationContracts } from '../../adapters/contract-tests/auth.contract.ts';
for (const [name, contract] of authenticationContracts)
    test('embedded Phase 5: ' + name, async () => {
        const db = await createEmbeddedAdapter({ schema: 'dovetail_phase5' });
        try {
            await contract(db);
        }
        finally {
            await db.close();
        }
    }, 30000);
