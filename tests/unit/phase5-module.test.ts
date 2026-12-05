// Module authoring changes remain explicit, safe and independent of database availability.
import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, copyFile, rm, readFile } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { generateModule } from '../../scripts/generate-module.ts';
import { discoverModules } from '../../core/lib/modules.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { timedUpload } from '../../server/middleware/upload.ts';
test('root landing is valid and the module template is never discovered', async () => { const registry = await discoverModules(resolve('modules')); expect(registry.definitions().map(m => m.id).sort()).toEqual(['admin-panel', 'feeding', 'it-dashboard', 'landing', 'news', 'sign-in']); expect(registry.get('landing').route).toBe('/'); expect(() => createModuleRegistry([{ id: 'bad', name: 'Bad', route: '//evil.com', dataTypes: ['string'], maximumBytes: 1 }])).toThrow(); });
test('module generation previews, escapes names, refuses overwrite and grants no permissions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dovetail-generator-'));
    if (isAbsolute(relative(resolve(tmpdir()), root)) || relative(resolve(tmpdir()), root).startsWith('..'))
        throw Error('Unsafe temporary path');
    try {
        await mkdir(join(root, '_template', 'client'), { recursive: true });
        await mkdir(join(root, '_template', 'server'), { recursive: true });
        for (const file of ['module.config.ts', 'client/module.tsx', 'server/routes.ts'])
            await copyFile(join('modules', '_template', file), join(root, '_template', file));
        expect((await generateModule({ root, id: 'new-module' })).apply).toBe(false);
        expect((await discoverModules(root)).definitions()).toEqual([]);
        await generateModule({ root, id: 'new-module', name: "A developer's module", apply: true });
        const definition = (await discoverModules(root)).get('new-module');
        expect(definition.name).toBe("A developer's module");
        expect(definition.publicRead).toBe(false);
        expect(definition.permissions).toBeUndefined();
        expect(definition.dataTypes).toEqual([]);
        expect(await readFile(join(root, 'new-module', 'server/routes.ts'), 'utf8')).toContain('authorizeModule');
        const original = await readFile(join(root, 'new-module', 'module.config.ts'), 'utf8');
        await expect(generateModule({ root, id: 'new-module', apply: true })).rejects.toThrow('Duplicate');
        expect(await readFile(join(root, 'new-module', 'module.config.ts'), 'utf8')).toBe(original);
        await expect(generateModule({ root, id: '../escape', apply: true })).rejects.toThrow();
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('local upload deadline cancels a stalled body', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const timed = timedUpload(new Request('http://localhost/dovetail-storage', { method: 'PUT', body: stream, duplex: 'half' } as RequestInit), 10);
    try {
        await expect(timed.request.arrayBuffer()).rejects.toThrow('deadline');
        expect(cancelled).toBe(true);
    }
    finally {
        timed.close();
    }
});
