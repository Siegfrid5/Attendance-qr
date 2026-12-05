// Developer limits: volume defaults are starting values, not hosting guarantees.
import type { LimitsConfig, LimitsProfile, ResolvedLimits } from '../core/lib/validate.ts';
const MiB = 1024 * 1024;
const policy = (retentionDays: number | null, sampling = 1, enabled = true) => ({ enabled, sampling, retentionDays, perWindow: null });
export const profiles = Object.fromEntries((['free', 'standard', 'unbounded'] as const).map(name => {
  const free = name === 'free', unlimited = name === 'unbounded';
  return [name, {
    requests: { windowSeconds: 60, perKey: unlimited ? null : free ? 120 : 600,
      login:{windowSeconds:900,ip:10,account:5},itLogin:{windowSeconds:900,ip:5,account:5},guestCreation:{windowSeconds:60,perKey:unlimited?null:free?10:60}},
    logging: {
      guest_visit: policy(unlimited ? null : free ? 30 : 90, free ? 0.1 : 1),
      permission_denial: {...policy(unlimited ? null : free ? 30 : 90),perWindow:unlimited?null:free?30:120},
      read: {...policy(unlimited ? null : free ? 30 : 90),perWindow:unlimited?null:free?60:300},
      password_failure: policy(unlimited ? null : 180),
      session_failure: policy(unlimited ? null : 180, 1, false),
      application_error: { ...policy(unlimited ? null : free ? 30 : 90), perWindow: unlimited ? null : free ? 30 : 120 },
      maintenance: { batchSize: 100, lockTimeoutMs: 250, statementTimeoutMs: 1000 },
    },
    storage: { maximumFileBytes: unlimited ? null : (free ? 10 : 50) * MiB, quotaBytes: unlimited ? null : (free ? 400 : 10240) * MiB, abandonedUploadHours: 24 },
    database: { softCapBytes: unlimited ? null : (free ? 400 : 8192) * MiB },
    sessions: { liveGuestCap: unlimited ? null : free ? 5000 : 50000, onGuestCapacity: 'anonymous', opportunisticCleanupBatch: 50, cleanupBatch: 500 },
    versions: { historyDepth: unlimited ? null : free ? 20 : 100 },
  } satisfies ResolvedLimits];
})) as Record<LimitsProfile, ResolvedLimits>;
export default ({ profile: 'free', overrides: {} } satisfies LimitsConfig) as LimitsConfig;
