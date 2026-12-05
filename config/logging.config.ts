// Post-commit observers; event enablement, volume and retention live in limits.config.ts.
import type { LoggingConfig } from '../core/lib/validate.ts';
export default ({
  hookTimeoutMs: 1000,
  hooks: [],
} satisfies LoggingConfig) as LoggingConfig;
