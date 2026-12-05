// Local artifact preparation only: no Vercel API, database, environment upload or deployment.
import { generateModuleManifest } from './module-manifest.ts';
import { cp, mkdir, rm, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedingInstallAssets } from '../modules/feeding/assets.ts';
export async function prepareVercelAssets(root: string) {
    const base = await realpath(root), dist = await realpath(resolve(base, 'dist'));
    const within = (path: string) => {
        const rel = relative(base, path);
        if (rel.startsWith('..') || isAbsolute(rel))
            throw Error('Unsafe build output');
    };
    within(dist);
    await mkdir(resolve(dist, 'vercel'), { recursive: true });
    const parent = await realpath(resolve(dist, 'vercel'));
    within(parent);
    const target = resolve(parent, 'static');
    within(target);
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    await cp(resolve(base, 'dist/client/assets'), resolve(target, 'assets'), { recursive: true });
    for (const file of feedingInstallAssets)
        await cp(resolve(base, 'dist/client', file), resolve(target, file));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await generateModuleManifest(resolve('modules'), resolve('.generated/server-modules.ts'));
    const child = Bun.spawn([process.execPath, 'node_modules/vite/bin/vite.js', 'build', '--config', 'client/vite.config.ts'], { stdio: ['inherit', 'inherit', 'inherit'] });
    const code = await child.exited;
    if (code)
        process.exitCode = code;
    else
        await prepareVercelAssets(process.cwd());
}
