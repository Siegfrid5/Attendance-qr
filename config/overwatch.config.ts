// Explicit default placement; owner policy and deployment configuration must agree.
import type { OverwatchConfig } from '../core/lib/validate.ts';
export default { mode: 'local', duty: 'site' } satisfies OverwatchConfig;
