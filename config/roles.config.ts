// Edit role settings here; Phase 2 validates subsets and enforces account boundaries.
import type { RolesConfig } from '../core/lib/validate.ts';
export default ({
  adminManagesAdmins: true,
  adminSlots: null,
  subsets: {},
  password: { minimumLength: 12, maximumBytes: 1024, algorithm: 'argon2id', memoryCost: 65536, timeCost: 2 },
  lockout: { failedAttempts: 5, durationSeconds: 900 },
} satisfies RolesConfig) as RolesConfig;
