// Phase 4 acceptance entry point; hosted Storage remains an explicit separate command.
import { test } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { runPostContract, runPostRollbackContract, runPostCleanupContract, runStorageContract, runUploadRecoveryContract, runUploadLifecycleContract, runRuntimeRefreshContract, runPostUpgradeContract } from '../../adapters/contract-tests/posts.contract.ts';
for (const [name, contract] of [['posts, revisions, policy and history', runPostContract], ['atomic audits and counters', runPostRollbackContract], ['exact IT cleanup and durable logs', runPostCleanupContract], ['private disk upload and retained accounting', runStorageContract], ['upload failure recovery and quotas', runUploadRecoveryContract], ['attachment retries and exclusive cleanup claims', runUploadLifecycleContract], ['idempotent owner runtime grants', runRuntimeRefreshContract], ['legacy file upgrade preserves unknown accounting', runPostUpgradeContract]] as const) {
    test('embedded Phase 4: ' + name, async () => {
        const db = await createEmbeddedAdapter({ schema: 'dovetail_phase4' });
        try {
            await contract(db);
        }
        finally {
            await db.close();
        }
    }, 30000);
}
