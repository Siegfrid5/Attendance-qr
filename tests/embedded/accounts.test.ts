// Tier 2: production account service, restricted role and real application migrations.
import {test} from 'bun:test';
import {createEmbeddedAdapter} from '../helpers/embedded.ts';
import {runAccountsContract} from '../../adapters/contract-tests/accounts.contract.ts';
import {runUsernameMigrationContract} from '../../adapters/contract-tests/username-migration.contract.ts';

async function isolated(callback: (db: import('../../core/lib/db.ts').DatabaseAdapter) => Promise<void>) {
  const db=await createEmbeddedAdapter({schema:'dovetail_accounts_embedded'});
  try{await callback(db);}finally{await db.close();}
}
test('embedded accounts: restricted-role service, audits, counters and revocation',()=>isolated(runAccountsContract),30000);
test('embedded username migration: collision rollback and case-insensitive uniqueness',()=>isolated(runUsernameMigrationContract),30000);
