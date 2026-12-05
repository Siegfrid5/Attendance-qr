// Trusted Admin definition. Central grants remain authoritative.
import type { ModuleDefinition } from '../../core/modules/registry.ts';
export default { id: 'admin-panel', name: 'Admin', route: '/admin', dataTypes: ['string'], maximumBytes: 16384, publicRead: false, permissions: { member: [], 'view-only': [] }, session: { authenticated: true } } satisfies ModuleDefinition;
