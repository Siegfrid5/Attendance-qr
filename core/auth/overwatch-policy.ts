// Read-only runtime boundary; deployment trust changes remain owner-side.
import type { SqlExecutor } from '../lib/db.ts';
import type { OverwatchPolicy } from '../lib/validate.ts';
import { validateOverwatchPolicy } from '../lib/validate.ts';

export async function readOverwatchPolicy(database: SqlExecutor, expectedInstallationId?: string): Promise<OverwatchPolicy> {
  try {
    const rows = await database.execute('SELECT installation_id AS "installationId", mode, authority_epoch::text AS "authorityEpoch", management_audience AS "managementAudience",site_role AS "siteRole",head_role AS "headRole",gateway_profile AS "gatewayProfile" FROM overwatch_policy');
    return validateOverwatchPolicy(rows, expectedInstallationId);
  } catch (error) { throw error; }
}
