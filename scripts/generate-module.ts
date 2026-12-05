// Previewable module scaffolding; validates identity/routes and never overwrites existing files.
import { mkdir, readFile, writeFile, rename, rm, realpath, lstat } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateModuleDefinition } from '../core/lib/validate.ts';
import { discoverModules } from '../core/lib/modules.ts';
import { ConfigurationError } from '../core/errors/index.ts';
export interface GenerateModuleOptions {
    root: string;
    id: string;
    name?: string;
    route?: string;
    apply?: boolean;
}
export async function generateModule({ root, id, name = id, route = '/' + id, apply = false }: GenerateModuleOptions) {
    const definition = validateModuleDefinition({ id, name, route, publicRead: false }), base = await realpath(root), target = resolve(base, id), rel = relative(base, target);
    if (rel.startsWith('..') || isAbsolute(rel))
        throw new ConfigurationError('Module path escapes root');
    if ((await discoverModules(base)).definitions().some(m => m.id === id || m.route === route))
        throw new ConfigurationError('Duplicate module ID or route');
    try {
        await lstat(target);
        throw new ConfigurationError('Module target already exists');
    }
    catch (error) {
        if ((error as {
            code?: string;
        }).code !== 'ENOENT')
            throw error;
    }
    const files = ['module.config.ts', 'client/module.tsx', 'server/routes.ts'];
    if (!apply)
        return { apply: false, id, route, files };
    const temporary = join(base, '.dovetail-module-' + crypto.randomUUID());
    if (relative(base, temporary).startsWith('..'))
        throw new ConfigurationError('Invalid scaffold directory');
    await mkdir(temporary);
    try {
        for (const file of files) {
            const source = await readFile(join(base, '_template', file), 'utf8');
            const values: Record<string, string> = { __MODULE_ID__: definition.id, __MODULE_NAME__: definition.name, __MODULE_ROUTE__: definition.route };
            let output = source;
            for (const [key, value] of Object.entries(values))
                output = output.replaceAll("'" + key + "'", () => JSON.stringify(value));
            await mkdir(resolve(temporary, file, '..'), { recursive: true });
            await writeFile(join(temporary, file), output, { flag: 'wx' });
        }
        await rename(temporary, target);
    }
    catch (error) {
        await rm(temporary, { recursive: true, force: true });
        throw error;
    }
    return { apply: true, id, route, files };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [id, ...args] = process.argv.slice(2);
        if (!id || args.some(a => a !== '--apply'))
            throw new ConfigurationError('Usage: bun run generate-module MODULE_ID [--apply]');
        console.log(JSON.stringify(await generateModule({ root: fileURLToPath(new URL('../modules/', import.meta.url)), id, apply: args.includes('--apply') })));
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Module generation failed.');
        process.exitCode = 1;
    }
}
