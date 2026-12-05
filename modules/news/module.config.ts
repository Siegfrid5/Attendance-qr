// Trusted News definition. Central grants remain authoritative.
import type { ModuleDefinition } from '../../core/modules/registry.ts';
export default { id: 'news', name: 'News', route: '/news', dataTypes: ['integer', 'string', 'image', 'pdf', 'office-file'], maximumBytes: 10 * 1024 * 1024, publicRead: true } satisfies ModuleDefinition;
