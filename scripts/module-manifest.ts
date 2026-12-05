// Build-only static imports make trusted module definitions traceable by serverless bundlers.
import { readdir, realpath, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverModules } from '../core/lib/modules.ts';
import { ConfigurationError } from '../core/errors/index.ts';
export async function generateModuleManifest(root: string, output: string) {
    const base = await realpath(root);
    await discoverModules(base);
    const paths: string[] = [];
    const walk = async (dir: string) => {
        for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
            if (entry.isSymbolicLink())
                throw new ConfigurationError('Symlinks are not allowed in module discovery');
            if (dir === base && entry.name === '_template')
                continue;
            const path = join(dir, entry.name);
            if (entry.isDirectory())
                await walk(path);
            else if (entry.name === 'module.config.ts')
                paths.push(path);
        }
    };
    await walk(base);
    const imports = paths.map((p, i) => { const local = relative(dirname(resolve(output)), p).replaceAll('\\', '/'); return 'import definition' + i + ' from ' + JSON.stringify(local.startsWith('.') ? local : './' + local) + ';'; });
    const source = '// Generated server-only imports. Rebuild after changing module files; never import into clients.\n' + imports.join('\n') + '\nexport default [' + paths.map((_, i) => 'definition' + i).join(',') + '];\n';
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, source);
    return { modules: paths.length };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    console.log(JSON.stringify(await generateModuleManifest(fileURLToPath(new URL('../modules/', import.meta.url)), fileURLToPath(new URL('../.generated/server-modules.ts', import.meta.url)))));
