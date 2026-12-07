import type { DovetailConfig } from '../../core/lib/validate.ts';
import type { ModuleRegistry } from '../../core/modules/registry.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';

export function feedingRegistry(registry: ModuleRegistry): ModuleRegistry {
    return createModuleRegistry([registry.get('feeding')]);
}

export function feedingConfig(config: DovetailConfig): DovetailConfig {
    return {
        ...config,
        adapters: { ...config.adapters, database: 'postgres', storage: 'none' },
        roles: { ...config.roles, adminManagesAdmins: true },
        permissions: {
            ...config.permissions,
            grants: {
                admin: { accounts: ['view', 'create', 'update'], feeding: ['view', 'create', 'update'] },
                member: { feeding: ['view', 'create'] },
                'view-only': {},
            },
        },
    };
}
