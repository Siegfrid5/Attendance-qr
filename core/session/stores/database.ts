// Database session read uses one statement snapshot; no row locks or cached authority.
import type { SqlExecutor } from '../../lib/db.ts';
import type { Role, AccountStatus } from '../../lib/validate.ts';
import type { SessionMetadata } from '../session-manager.ts';
const readQuery = `WITH instant AS MATERIALIZED (SELECT COALESCE($2::timestamptz,clock_timestamp()) AS now)
  SELECT s.id,s.actor_uid AS "actorUid",s.account_uid AS "accountUid",s.role,s.installation_id AS "installationId",s.audience,s.authority_epoch::text AS "authorityEpoch",s.operator_ref AS "operatorRef",s.created_at AS "createdAt",
    s.last_seen_at AS "lastSeenAt",s.maximum_idle_ms::text AS "maximumIdleMs",s.idle_expires_at AS "idleExpiresAt",s.absolute_expires_at AS "absoluteExpiresAt",
    s.revoked_at AS "revokedAt",a.uid AS "uid",a.username,a.role AS "accountRole",a.subset,a.status,instant.now,
    (s.revoked_at IS NULL AND s.idle_expires_at > instant.now AND s.absolute_expires_at > instant.now AND s.installation_id=p.installation_id AND
      ((s.role<>'IT' AND s.audience='site' AND s.authority_epoch=0) OR
       (s.role='IT' AND p.mode IN ('local','wireless') AND s.audience=p.management_audience AND s.authority_epoch=p.authority_epoch AND
        ((p.mode='local' AND s.operator_ref IS NULL) OR
         (p.mode='wireless' AND ((p.gateway_profile='direct' AND s.operator_ref IS NULL) OR
          (p.gateway_profile='cloudflare' AND s.operator_ref ~ '^[a-f0-9]{64}$')))))) AND
      ((s.account_uid IS NULL AND s.role='view-only') OR (a.uid=s.actor_uid AND a.status='active' AND a.role=s.role))) AS valid
  FROM sessions s LEFT JOIN accounts a ON a.uid=s.account_uid CROSS JOIN instant JOIN overwatch_policy p ON p.singleton=1 WHERE s.id=$1`;
export function readSession(database: SqlExecutor, id: string, now: string | null = null): Promise<SessionRow | undefined> {
  return database.execute<SessionRow>(readQuery, [id, now]).then(rows => rows[0]);
}

export interface SessionRow extends SessionMetadata {
  maximumIdleMs: string;
  uid: string | null; username: string | null; accountRole: Role | null; subset: string | null; status: AccountStatus | null;
  now: Date | string; valid: boolean | null;
}
export interface SessionStore { readSession: typeof readSession; }
