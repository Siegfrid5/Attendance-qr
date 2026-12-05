// Packaging regressions: emitted imports and isolated deployment roots, with no provider access.
import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageVercelSource } from '../../scripts/stage-vercel.ts';
import { emitHostingJavaScript } from '../../scripts/check-hosting.ts';
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-stage-'));
    for (const folder of ['api', 'adapters/database', 'adapters/hosting', 'adapters/storage', 'client', 'config', 'core', 'db/schema', 'modules', 'server', 'scripts'])
        await mkdir(join(root, folder), { recursive: true });
    for (const file of ['package.json', 'dovetail.config.ts', 'scripts/build-vercel.ts', 'scripts/module-manifest.ts', 'scripts/database-privileges.ts'])
        await writeFile(join(root, file), '{}');
    await writeFile(join(root, 'bun.lock'), 'fixture lock');
    await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { rewriteRelativeImportExtensions: true } }));
    await writeFile(join(root, 'vercel.json'), JSON.stringify({ bunVersion: '1.x', regions: ['syd1'] }));
    await writeFile(join(root, 'vercel.node.json'), JSON.stringify({ regions: ['syd1'] }));
    await writeFile(join(root, 'api/index.ts'), 'export default {};');
    await writeFile(join(root, 'modules', 'module.config.ts'), 'export default {};');
    return root;
}
async function files(root: string, prefix = ''): Promise<string[]> {
    const result: string[] = [];
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
        const path = join(prefix, entry.name);
        if (entry.isDirectory())
            result.push(...await files(root, path));
        else
            result.push(path.replaceAll('\\', '/'));
    }
    return result.sort();
}
test('Node staging replaces only the staged root config and omits private and owner-tool files', async () => {
    const root = await fixture();
    try {
        for (const folder of ['.local', 'client/dist', 'client/node_modules', 'tests', 'db/migrations', 'adapters/contract-tests'])
            await mkdir(join(root, folder), { recursive: true });
        for (const file of ['.env', '.local/private.json', 'core/.env', 'client/.env.local', 'client/dist/stale.js', 'client/node_modules/secret.json', 'tests/private.ts', 'db/migrations/owner.sql', 'adapters/contract-tests/fixture.ts', 'scripts/database-admin.ts'])
            await writeFile(join(root, file), 'PRIVATE_FIXTURE_ONLY');
        const original = await readFile(join(root, 'vercel.json'), 'utf8'), stage = await stageVercelSource(root, 'node');
        expect(JSON.parse(await readFile(join(stage.directory, 'vercel.json'), 'utf8'))).toEqual({ regions: ['syd1'] });
        expect(await readFile(join(root, 'vercel.json'), 'utf8')).toBe(original);
        const staged = await files(stage.directory);
        expect(staged).toContain('api/index.ts');
        expect(staged).toContain('scripts/build-vercel.ts');
        expect(staged).toContain('scripts/module-manifest.ts');
        expect(staged).toContain('scripts/database-privileges.ts');
        expect(staged).toContain('modules/module.config.ts');
        expect(staged.filter(f => f !== '.vercelignore' && (f.includes('/.') || f.startsWith('.') || /tests|migrations|database-admin|node_modules|dist/.test(f)))).toEqual([]);
        for (const file of staged)
            expect(await readFile(join(stage.directory, file), 'utf8')).not.toContain('PRIVATE_FIXTURE_ONLY');
        expect(stage.deployed).toBe(false);
        expect(stage.fingerprint).toHaveLength(64);
        expect(stage.files).toBe(staged.length);
        expect(await readFile(join(stage.directory, '.vercelignore'), 'utf8')).toContain('.generated/**');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('Bun staging retains bunVersion and repeated staging uses fresh directories with identical bytes', async () => {
    const root = await fixture();
    try {
        const a = await stageVercelSource(root, 'bun'), b = await stageVercelSource(root, 'bun');
        expect(a.directory).not.toBe(b.directory);
        expect(a.fingerprint).toBe(b.fingerprint);
        expect(JSON.parse(await readFile(join(a.directory, 'vercel.json'), 'utf8')).bunVersion).toBe('1.x');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('staging rejects mismatched runtime configuration and missing import rewriting before creating output', async () => {
    const root = await fixture();
    try {
        await writeFile(join(root, 'vercel.node.json'), JSON.stringify({ bunVersion: '1.x' }));
        expect(await errorOf(stageVercelSource(root, 'node'))).toBeInstanceOf(Error);
        expect(await errorOf(access(join(root, '.local')))).toBeInstanceOf(Error);
        await writeFile(join(root, 'vercel.node.json'), '{}');
        await writeFile(join(root, 'tsconfig.json'), '{}');
        expect(await errorOf(stageVercelSource(root, 'node'))).toBeInstanceOf(Error);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('hosting emit refuses a tsconfig that would retain .ts imports', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-emit-'));
    try {
        await mkdir(join(root, 'output'));
        await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true, allowImportingTsExtensions: true }, files: ['api/index.ts'] }));
        await mkdir(join(root, 'api'));
        await writeFile(join(root, 'api/index.ts'), 'export default {};');
        const failure = await errorOf(emitHostingJavaScript(root, join(root, 'output')));
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toContain('rewriteRelativeImportExtensions');
        expect(await readdir(join(root, 'output'))).toEqual([]);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('new packaging commands import without staging, provider access or environment output', () => {
    const environment = { ...process.env };
    for (const name of Object.keys(environment))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|SUPABASE|^IT_|^VERCEL/.test(name))
            delete environment[name];
    const result = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', "await import('./scripts/stage-vercel.ts');await import('./scripts/check-hosting.ts')"], { env: environment });
    expect(result.exitCode).toBe(0);
    expect(new TextDecoder().decode(result.stdout)).toBe('');
    expect(new TextDecoder().decode(result.stderr)).toBe('');
});
