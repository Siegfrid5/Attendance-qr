// Native server/core imports must remain inert; the Bun CLI check is independent of Node.
import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
const clean = { ...process.env };
for (const key of Object.keys(clean))
    if (/DATABASE|PASSWORD|TOKEN|SECRET|SUPABASE|^IT_|^CI$/i.test(key))
        delete clean[key];
const hasNode = spawnSync('node', ['--version']).status === 0;
if (!hasNode && ['true', '1'].includes(process.env.CI ?? ''))
    throw Error('CI requires Node for Phase 5 native compatibility');
if (!hasNode)
    console.warn('*** PHASE 5 NODE COMPATIBILITY SKIPPED: Node unavailable locally; CI requires it. ***');
(hasNode ? test : test.skip)('Node imports Phase 5 server, auth and host commands without starting them', () => { const paths = ['server/app', 'server/start', 'core/auth/login', 'core/rate-limits/limiter', 'scripts/bootstrap', 'scripts/generate-module', 'scripts/sync-modules', 'scripts/verify-phase5']; const result = spawnSync('node', ['--input-type=module', '-e', paths.map(p => "await import('./" + p + ".ts')").join(';')], { env: clean, encoding: 'utf8' }); expect(result.status).toBe(0); expect(result.stdout).toBe(''); expect(result.stderr).toBe(''); });
test('Bun startup and bootstrap refuse missing private configuration without connecting', () => {
    for (const [file, message] of [['server/start.ts', 'DATABASE_URL is required'], ['scripts/bootstrap.ts', 'DATABASE_URL_DIRECT is required'], ['scripts/sync-modules.ts', 'DATABASE_URL is required']]) {
        const result = spawnSync(process.execPath, ['--no-env-file', file], { env: clean, encoding: 'utf8' });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(message);
        expect(result.stdout).toBe('');
    }
});
