// Trusted module definitions are authoritative; database metadata is only a synchronized snapshot.
import type { Database } from '../lib/db.ts';
import type { Action } from '../rbac/reason-codes.ts';
import type { Role } from '../lib/validate.ts';
import { validateModuleDefinition } from '../lib/validate.ts';
import { ConfigurationError } from '../errors/index.ts';
export type DataType = 'integer' | 'string' | 'image' | 'pdf' | 'office-file';
export interface ModuleDefinition {
    id: string;
    name: string;
    route: string;
    dataTypes?: DataType[];
    maximumBytes?: number;
    publicRead?: boolean;
    display?: {
        label?: string;
        description?: string;
    };
    permissions?: Partial<Record<Role, Action[]>>;
    session?: {
        authenticated?: boolean;
        maximumAgeSeconds?: number;
        idleSeconds?: number;
    };
    ingestion?: (value: unknown) => unknown | Promise<unknown>;
}
export interface RegisteredModule extends ModuleDefinition {
    dataTypes: DataType[];
    maximumBytes: number;
}
export interface ModuleRegistry {
    get(id: string): RegisteredModule;
    definitions(): readonly RegisteredModule[];
    synchronize(database: Database): Promise<{
        available: string[];
        unavailable: string[];
    }>;
}
export function createModuleRegistry(input: readonly ModuleDefinition[]): ModuleRegistry {
    const definitions = input.map(validateModuleDefinition);
    if (new Set(definitions.map(m => m.id)).size !== definitions.length || new Set(definitions.map(m => m.route)).size !== definitions.length)
        throw new ConfigurationError('Duplicate module ID or route');
    // Freeze nested metadata too so a plugin cannot change policy after validation.
    function freeze<T>(value: T): T {
        if (value && typeof value === 'object') {
            for (const child of Object.values(value))
                freeze(child);
            Object.freeze(value);
        }
        return value;
    }
    definitions.forEach(freeze);
    const byId = new Map(definitions.map(m => [m.id, m]));
    return {
        get(id) {
            const module = byId.get(id);
            if (!module)
                throw new ConfigurationError('Module unavailable: ' + id);
            return module;
        },
        definitions: () => Object.freeze([...definitions]),
        async synchronize(database) {
            return database.transaction(async (tx) => {
                for (const definition of definitions) {
                    const { ingestion: _, ...metadata } = definition;
                    await tx.execute('INSERT INTO modules(id,name,route,config) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,route=EXCLUDED.route,config=EXCLUDED.config', [definition.id, definition.name, definition.route, JSON.stringify(metadata)]);
                }
                const rows = await tx.execute<{
                    id: string;
                }>('SELECT id FROM modules ORDER BY id');
                return { available: definitions.map(m => m.id), unavailable: rows.filter(r => !byId.has(r.id)).map(r => r.id) };
            });
        },
    };
}
