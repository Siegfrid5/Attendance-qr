// Phase 4 acceptance entry point; hosted Storage remains an explicit separate command.
import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
const hasNode = spawnSync('node', ['--version']).status === 0;
if (!hasNode && ['true', '1'].includes(process.env.CI ?? ''))
    throw new Error('CI requires Node for Phase 4 native compatibility');
if (!hasNode)
    console.warn('*** PHASE 4 NODE COMPATIBILITY SKIPPED: Node is unavailable locally. CI requires it. ***');
(hasNode ? test : test.skip)('Node native imports and file detection work without executing maintenance', () => {
    const env = { ...process.env };
    for (const key of Object.keys(env))
        if (/DATABASE|PASSWORD|TOKEN|SECRET|^CI$/i.test(key))
            delete env[key];
    const result = spawnSync('node', ['--input-type=module', '-e', "await import('./core/modules/registry.ts'); await import('./core/posts/post.service.ts'); await import('./core/storage/uploads.ts'); await import('./core/storage/cleanup.ts'); await import('./adapters/storage/local.adapter.ts'); await import('./adapters/storage/supabase.adapter.ts'); await import('./scripts/storage-maintenance.ts'); await import('./scripts/verify-storage.ts'); const {inspectContent}=await import('./core/posts/content.ts'); if((await inspectContent(new TextEncoder().encode('%PDF-1.7 fixture'),'pdf',100)).mime!=='application/pdf')throw Error('PDF detection failed');"], { env, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
});
