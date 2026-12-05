import type { ModuleDefinition } from '../../core/modules/registry.ts';

export default {
    id: 'feeding', name: 'Feeding Program', route: '/feeding', publicRead: false,
    session: { authenticated: true }, permissions: { member: ['view', 'create'], 'view-only': [] },
} satisfies ModuleDefinition;
