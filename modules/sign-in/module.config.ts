// Trusted Sign in definition. Central grants remain authoritative.
import type { ModuleDefinition } from '../../core/modules/registry.ts';
export default { id: 'sign-in', name: 'Sign in', route: '/sign-in', dataTypes: ['string'], maximumBytes: 16384, publicRead: true } satisfies ModuleDefinition;
