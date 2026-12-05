// Direct heads expose their login screen, but only on the developer-configured HTTPS origin.
import type { AccessVerifier } from './cloudflare-access.ts';
import { AuthorizationError, ConfigurationError } from '../errors/index.ts';

export function createDirectOverwatchAccess(origin: string): AccessVerifier {
  let canonical: URL;
  try { canonical = new URL(origin); }
  catch { throw new ConfigurationError('Canonical private HTTPS origin required'); }
  if (canonical.origin !== origin || canonical.protocol !== 'https:')
    throw new ConfigurationError('Canonical private HTTPS origin required');
  return async function verifyDirectAccess(request: Request): Promise<null> {
    try {
      if (new URL(request.url).origin !== origin) throw new AuthorizationError('DENY_PROTECTED_IT');
      // Gateway headers have no identity authority in the direct profile.
      return null;
    } catch { throw new AuthorizationError('DENY_PROTECTED_IT'); }
  };
}
