// Session authority comes from fresh database state, never a cookie's claims.
import type { SessionConfig } from '../core/lib/validate.ts';
export default ({
  transport: 'cookie', store: 'database', touchWindowSeconds: 60,
  cookie: { name: '__Host-dovetail_session', httpOnly: true, secure: true, sameSite: 'Lax' },
  development: { insecureLocalhost: false },
  csrf: true,
  expiry: {
    IT: { idleSeconds: 900, absoluteSeconds: 3600 },
    admin: { idleSeconds: 1800, absoluteSeconds: 28800 },
    member: { idleSeconds: 3600, absoluteSeconds: 86400 },
    'view-only': { idleSeconds: 1800, absoluteSeconds: 28800 },
  },
} satisfies SessionConfig) as SessionConfig;
