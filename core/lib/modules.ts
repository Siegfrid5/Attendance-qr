// Thin Node/Bun filesystem boundary; only trusted developer-owned code is imported.
import { readdir, realpath } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createModuleRegistry } from '../modules/registry.ts';
import type { ModuleDefinition, ModuleRegistry } from '../modules/registry.ts';
import { ConfigurationError } from '../errors/index.ts';
export async function discoverModules(root: string): Promise<ModuleRegistry> {
    const base = await realpath(resolve(root)), definitions: ModuleDefinition[] = [];
    async function walk(directory: string): Promise<void> {
        for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.isSymbolicLink())
                throw new ConfigurationError('Symlinks are not allowed in module discovery');
            const path = join(directory, entry.name), resolved = await realpath(path), rel = relative(base, resolved);
            if (rel.startsWith('..') || isAbsolute(rel))
                throw new ConfigurationError('Module path escapes discovery root');
            if (directory === base && entry.name === '_template') continue;
            if (entry.isDirectory())
                await walk(path);
            else if (entry.name === 'module.config.ts')
                definitions.push((await import(pathToFileURL(path).href)).default);
        }
    }
    await walk(base);
    return createModuleRegistry(definitions);
}
