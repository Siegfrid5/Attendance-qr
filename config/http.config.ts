// HTTP admission and transport defaults. Secrets remain private hosting inputs.
import type { HttpConfig } from '../core/lib/validate.ts';
export default { authBodyBytes: 8192, jsonBodyBytes: 262144, uploadTimeoutMs: 30000, preAuthSeconds: 300, maximumConcurrentHashes: 2, maximumConcurrentRequests: null, itIpAllowlist: [] } satisfies HttpConfig;
