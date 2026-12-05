// Trusted Home definition. Central grants remain authoritative.
import type { ModuleDefinition } from '../../core/modules/registry.ts';
export default { id: 'landing', name: 'Home', route: '/', dataTypes: ['string'], maximumBytes: 16384, publicRead: true } satisfies ModuleDefinition;
