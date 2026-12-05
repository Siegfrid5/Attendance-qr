// Developer selections. Implement and wire replacements in server composition; names alone do not load adapters.
import type { DovetailConfig } from './core/lib/validate.ts';
import roles from './config/roles.config.ts';
import permissions from './config/permissions.config.ts';
import uid from './config/uid.config.ts';
import session from './config/session.config.ts';
import limits from './config/limits.config.ts';
import logging from './config/logging.config.ts';
import http from './config/http.config.ts';
import overwatch from './config/overwatch.config.ts';
export default ({
  adapters: { database: 'supabase', storage: 'supabase', hosting: 'vercel' },
  roles, permissions, uid, session, logging, limits, http, overwatch,
} satisfies DovetailConfig) as DovetailConfig;
