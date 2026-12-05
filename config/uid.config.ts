// Default identity format; letter codes work without an extra UID strategy.
import type { UidConfig } from '../core/lib/validate.ts';
export default ({
  strategy: 'default',
  codes: { IT: '001', admin: '002', member: '003', 'view-only': '004' },
  timezone: 'UTC',
  accountWidth: 4,
  postWidth: 6,
} satisfies UidConfig) as UidConfig;
