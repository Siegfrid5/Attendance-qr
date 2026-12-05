// Local build/import smoke only: this does not invoke Vercel or certify its deployment packager.
import assert from 'node:assert/strict';
import { readdir, readFile, mkdir, mkdtemp, writeFile, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateModuleManifest } from './module-manifest.ts';
import ts from 'typescript';
// Vercel emits separate JavaScript files; a bundled-only smoke test misses stale .ts imports.
export async function emitHostingJavaScript(root: string, output: string): Promise<{
    entry: string;
    files: number;
}> {
    const base = await realpath(root), destination = await realpath(output), rel = relative(base, destination);
    if (!rel || rel.startsWith('..') || isAbsolute(rel))
        throw Error('Hosting emit output must be inside the project');
    const config = ts.readConfigFile(join(base, 'tsconfig.json'), ts.sys.readFile);
    if (config.error)
        throw Error('Cannot read hosting TypeScript configuration');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, base);
    if (parsed.errors.length)
        throw Error('Invalid hosting TypeScript configuration');
    if (parsed.options.rewriteRelativeImportExtensions !== true)
        throw Error('Hosting emission requires rewriteRelativeImportExtensions');
    let files = 0;
    const program = ts.createProgram([join(base, 'api/index.ts')], { ...parsed.options, noEmit: false, noEmitOnError: true, sourceMap: false, declaration: false, rootDir: base, outDir: destination });
    const result = program.emit(undefined, (path, text) => { ts.sys.writeFile(path, text); files++; });
    if (result.emitSkipped || result.diagnostics.some(d => d.category === ts.DiagnosticCategory.Error))
        throw Error('Hosting JavaScript emission failed');
    await writeFile(join(destination, 'package.json'), JSON.stringify({ type: 'module' }) + '\n');
    return { entry: join(destination, 'api/index.js'), files };
}
export async function checkHosting() {
    await generateModuleManifest('modules', '.generated/server-modules.ts');
    await mkdir('.generated', { recursive: true });
    const emitted = await emitHostingJavaScript(process.cwd(), await mkdtemp(resolve('.generated/hosting-emit-')));
    const children = await readdir('node_modules/@node-rs');
    assert(children.some(n => n.startsWith('argon2-')), 'Install optional Argon2 platform backend for the Node fallback');
    const env = { ...process.env };
    for (const key of Object.keys(env))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|SUPABASE|^IT_|^VERCEL$/.test(key))
            delete env[key];
    for (const target of ['bun', 'node'] as const) {
        const output = '.generated/entry-' + target + '.mjs';
        const result = await Bun.build({ entrypoints: ['api/index.ts'], target, format: 'esm', packages: 'external', naming: 'entry-' + target + '.mjs', outdir: '.generated' });
        assert(result.success, 'Hosting build failed: ' + target);
        const text = await readFile(output, 'utf8');
        assert(text.includes('module.config.ts') || text.includes('News'), 'Trusted module definitions missing from hosting bundle');
        const code = "const emitted=(await import(" + JSON.stringify(pathToFileURL(emitted.entry).href) + ")).default;if(typeof emitted.fetch!=='function'||(await emitted.fetch(new Request('https://smoke.invalid/api/modules'))).status!==503)throw Error('Emitted JavaScript import failed');const source=(await import('./api/index.ts')).default;if(typeof source.fetch!=='function')throw Error('Native TypeScript entry import failed');const entry=(await import('./" + output + "')).default; if(typeof entry.fetch!=='function')throw Error('Missing fetch entry');const r=await entry.fetch(new Request('https://smoke.invalid/api/modules'));if(r.status!==503)throw Error('Inert import/trust check failed');for(const path of ['reset-it','rotate-it-secret','transfer-it','seed-demo','owner-context','module-manifest','build-vercel'])await import('./scripts/'+path+'.ts');const p=await import('./core/auth/password.ts');const emittedPasswords=await import(" + JSON.stringify(pathToFileURL(resolve(emitted.entry, '../../core/auth/password.js')).href) + ");const h=await p.hashPassword('Local packaging check only!');if(!await emittedPasswords.verifyPassword('Local packaging check only!',h))throw Error('Emitted password verification failed');const emittedHash=await emittedPasswords.hashPassword('Local packaging check only!');if(!await p.verifyPassword('Local packaging check only!',emittedHash))throw Error('Emitted password backend failed');";
        const args = target === 'bun' ? [process.execPath, '--no-env-file', '--eval', code] : ['node', '--input-type=module', '--eval', code];
        const child = Bun.spawn(args, { env, stdout: 'pipe', stderr: 'pipe' });
        const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        if (exit)
            throw Error('Hosting ' + target + ' smoke failed: ' + (out + err).slice(0, 2000));
        console.log(JSON.stringify({ target, build: 'passed', emittedJavaScript: 'passed', emittedFiles: emitted.files, inertFetch: 'passed', argon2: 'passed' }));
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    await checkHosting();
