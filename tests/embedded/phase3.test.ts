// Tier 2: actual migrations and shared Phase 3 contracts on embedded Postgres.
import {test} from 'bun:test';
import {createEmbeddedAdapter} from '../helpers/embedded.ts';
import {runSessionsContract} from '../../adapters/contract-tests/sessions.contract.ts';
import {runMaintenanceContract} from '../../adapters/contract-tests/maintenance.contract.ts';

async function isolated(callback: (db: import('../../core/lib/db.ts').DatabaseAdapter) => Promise<void>){const db=await createEmbeddedAdapter({schema:'dovetail_phase3_embedded'});try{await callback(db);}finally{await db.close();}}
test('embedded sessions: guest caps, silent failures, expiry, revocation and atomic audits',()=>isolated(runSessionsContract),30000);
test('embedded maintenance: retention, budgets, mandatory preservation and rollback',()=>isolated(runMaintenanceContract),30000);
