import type { SqlExecutor } from '../lib/db.ts';
import type { ActorContext } from '../modules/authority.ts';
import { readOverwatchPolicy } from '../auth/overwatch-policy.ts';
import { StorageError } from '../errors/index.ts';
export interface UploadAuthority {
  itInstallationId: string | null;
  itAudience: string | null;
  itAuthorityEpoch: string | null;
  itSessionId: string | null;
}
export async function checkUploadAuthority(tx: SqlExecutor, context: ActorContext, upload: UploadAuthority): Promise<void> {
  try {
    const [actor] = await tx.execute<{ role: string }>('SELECT role FROM accounts WHERE uid=$1', [context.actorUid]);
    if (actor?.role !== 'IT' && upload.itAuthorityEpoch === null) return;
    const policy = await readOverwatchPolicy(tx);
    if (actor?.role !== 'IT' || upload.itAuthorityEpoch !== policy.authorityEpoch || upload.itInstallationId !== policy.installationId ||
        upload.itAudience !== policy.managementAudience || upload.itSessionId !== (context.sessionId ?? null))
      throw new StorageError('Upload authority changed; prepare a new intent');
  } catch (error) { throw error; }
}
