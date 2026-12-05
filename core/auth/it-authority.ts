// Shared with the owner cutover: hold through each IT transaction, never across remote I/O.
import type { SqlExecutor } from '../lib/db.ts';
import { readOverwatchPolicy } from './overwatch-policy.ts';
import { readSession } from '../session/stores/database.ts';
import { AuthorizationError } from '../errors/index.ts';
export const IT_AUTHORITY_LOCK = "SELECT pg_advisory_xact_lock_shared(hashtext(current_schema()), hashtext('dovetail IT authority'))";
export const IT_CUTOVER_LOCK = "SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('dovetail IT authority'))";

export async function assertItAuthority(tx: SqlExecutor, actorUid: string, sessionId?: string | null, operatorRef?: string | null): Promise<void> {
  try {
    await tx.execute(IT_AUTHORITY_LOCK);
    const policy = await readOverwatchPolicy(tx);
    const [identity] = await tx.execute<{ duty: string }>('SELECT overwatch_runtime_duty() AS duty');
    if (policy.mode === 'headless' || !['owner', 'local', 'head'].includes(identity.duty))
      throw new AuthorizationError('DENY_PROTECTED_IT');
    if (sessionId != null) {
      const session = await readSession(tx, sessionId);
      if (!session?.valid || session.accountUid !== actorUid || session.actorUid !== actorUid || session.role !== 'IT' ||
          session.operatorRef !== null && session.operatorRef !== operatorRef)
        throw new AuthorizationError('DENY_INACTIVE_ACTOR');
      if (policy.mode === 'wireless' && (policy.gatewayProfile === 'direct' ? session.operatorRef !== null || operatorRef != null :
          !/^[a-f0-9]{64}$/.test(session.operatorRef ?? '') || session.operatorRef !== operatorRef))
        throw new AuthorizationError('DENY_INACTIVE_ACTOR');
    }
  } catch (error) { throw error; }
}
