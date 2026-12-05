// Trusted Overwatch definition. Central grants remain authoritative.
import type { ModuleDefinition } from '../../core/modules/registry.ts';
export default { id: 'it-dashboard', name: 'Overwatch', route: '/overwatch', dataTypes: ['string'], maximumBytes: 16384, publicRead: false, permissions: { admin: [], member: [], 'view-only': [] }, session: { authenticated: true } } satisfies ModuleDefinition;
