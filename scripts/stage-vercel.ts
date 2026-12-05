// Local source staging only. No credentials, provider API calls, installation or deployment.
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
export type HostingTarget = 'bun' | 'node';
export interface StagedVercelSource {
    target: HostingTarget;
    directory: string;
    files: number;
    fingerprint: string;
    configuration: 'vercel.json';
    deployed: false;
}
const folders = ['api', 'adapters/database', 'adapters/hosting', 'adapters/storage', 'client', 'config', 'core', 'db/schema', 'modules', 'server'];
const rootFiles = ['package.json', 'bun.lock', 'dovetail.config.ts', 'tsconfig.json', 'scripts/build-vercel.ts', 'scripts/module-manifest.ts', 'scripts/database-privileges.ts'];
const omitted = new Set(['node_modules', 'dist', 'coverage', 'test-results', 'playwright-report']);
export async function stageVercelSource(root: string, target: HostingTarget): Promise<StagedVercelSource> {
    if (target !== 'bun' && target !== 'node')
        throw Error('Hosting target must be bun or node');
    const base = await realpath(root), config = JSON.parse(await readFile(join(base, target === 'node' ? 'vercel.node.json' : 'vercel.json'), 'utf8')) as {
        bunVersion?: string;
    };
    if (target === 'node' && Object.hasOwn(config, 'bunVersion') || target === 'bun' && config.bunVersion !== '1.x')
        throw Error('Selected configuration does not match the requested runtime');
    const tsconfig = JSON.parse(await readFile(join(base, 'tsconfig.json'), 'utf8')) as {
        compilerOptions?: {
            rewriteRelativeImportExtensions?: boolean;
        };
    };
    if (tsconfig.compilerOptions?.rewriteRelativeImportExtensions !== true)
        throw Error('Staging requires rewriteRelativeImportExtensions for emitted function imports');
    const files: string[] = [];
    async function within(path: string) {
        const actual = await realpath(path), rel = relative(base, actual);
        if (rel.startsWith('..') || isAbsolute(rel))
            throw Error('Staging source escapes the project');
        return actual;
    }
    async function walk(folder: string): Promise<void> {
        const directory = await within(join(base, folder));
        for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            // Never copy local configuration, private directories or previously generated build artifacts.
            if (entry.name.startsWith('.') || omitted.has(entry.name))
                continue;
            if (entry.isSymbolicLink())
                throw Error('Staging refuses source symlinks');
            const path = join(folder, entry.name);
            if (entry.isDirectory())
                await walk(path);
            else if (entry.isFile())
                files.push(path);
        }
    }
    for (const folder of folders)
        await walk(folder);
    for (const file of rootFiles) {
        await within(join(base, file));
        files.push(file);
    }
    const stageParent = join(base, '.local', 'vercel-stage');
    await mkdir(stageParent, { recursive: true });
    const actualParent = await within(stageParent);
    // Always create a fresh directory: no recursive deletion, overwrite or stale-file reuse.
    const directory = await mkdtemp(join(actualParent, target + '-')), hash = createHash('sha256');
    for (const file of files.sort()) {
        const source = await within(join(base, file)), destination = join(directory, file);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(source, destination);
        hash.update(file.replaceAll('\\', '/') + '\0').update(await readFile(destination));
    }
    const configuration = JSON.stringify(config, null, 2) + '\n';
    await writeFile(join(directory, 'vercel.json'), configuration);
    hash.update('vercel.json\0' + configuration);
    const ignore = '.env\n.env.*\n.local\n.local/**\n.git\n.git/**\n.vercel\n.vercel/**\nnode_modules\nnode_modules/**\ndist\ndist/**\n.generated\n.generated/**\n';
    await writeFile(join(directory, '.vercelignore'), ignore);
    hash.update('.vercelignore\0' + ignore);
    const result: StagedVercelSource = { target, directory, files: files.length + 2, fingerprint: hash.digest('hex'), configuration: 'vercel.json', deployed: false };
    await writeFile(join(actualParent, 'latest-' + target + '.json'), JSON.stringify(result, null, 2) + '\n');
    return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const args = process.argv.slice(2);
        if (args.length !== 1 || !['bun', 'node'].includes(args[0]))
            throw Error('Usage: bun run stage:vercel bun|node');
        console.log(JSON.stringify(await stageVercelSource(fileURLToPath(new URL('../', import.meta.url)), args[0] as HostingTarget)));
    }
    catch (error) {
        console.error(error instanceof Error ? error.message : 'Source staging failed');
        process.exitCode = 1;
    }
}
