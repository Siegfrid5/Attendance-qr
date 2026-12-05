// Phase 4 acceptance entry point; hosted Storage remains an explicit separate command.
import { test } from 'bun:test';
import { withPostgresSchema } from '../helpers/postgres.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
import { runPostContract, runPostRollbackContract, runPostCleanupContract, runStorageContract, runUploadRecoveryContract, runUploadLifecycleContract, runRuntimeRefreshContract, runPostUpgradeContract, runPostListBatchContract } from '../../adapters/contract-tests/posts.contract.ts';
const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? ''))
    throw new Error('CI REQUIRES TEST_DATABASE_URL: Phase 4 cannot skip real Postgres');
if (!url)
    console.warn('*** PHASE 4 REAL POSTGRES SKIPPED: TEST_DATABASE_URL is unset. ***');
for (const [name, contract] of [['batched list authority and query counts', runPostListBatchContract], ['posts, revisions, policy and history', runPostContract], ['atomic audits and counters', runPostRollbackContract], ['exact IT cleanup and durable logs', runPostCleanupContract], ['private disk upload and retained accounting', runStorageContract], ['upload failure recovery and quotas', runUploadRecoveryContract], ['attachment retries and exclusive cleanup claims', runUploadLifecycleContract], ['idempotent owner runtime grants', runRuntimeRefreshContract], ['legacy file upgrade preserves unknown accounting', runPostUpgradeContract]] as const) {
    (url ? test : test.skip)('real Phase 4: ' + name, () => withPostgresSchema(url!, 'dovetail_phase4_', contract), postgresTestTimeout);
}
