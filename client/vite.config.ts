// Client-only build root/environment. Private root .env values are never bundled.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { feedingInstallAssets } from '../modules/feeding/assets.ts';
const root = fileURLToPath(new URL('./', import.meta.url)), backend = process.env.DEV_API_ORIGIN ?? 'http://localhost:3000', itPath = process.env.IT_LOGIN_PATH;
export default defineConfig({
    root, envDir: false,
    plugins: [react(), {
        name: 'feeding-offline-assets', apply: 'build',
        generateBundle(_options, bundle) {
            const worker = ts.transpileModule(readFileSync(resolve(root, 'feeding-sw.ts'), 'utf8'), {
                compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, moduleDetection: ts.ModuleDetectionKind.Legacy },
            }).outputText;
            const assets = Object.keys(bundle).filter(file => file.startsWith('assets/')).sort();
            const install = feedingInstallAssets.filter(file => file !== 'feeding-sw.js');
            const hash = createHash('sha256').update(worker).update(assets.join('\n'));
            for (const file of install) hash.update(readFileSync(resolve(root, 'public', file)));
            const config = { id: hash.digest('hex').slice(0, 20), urls: ['/', '/feeding', ...[...install, ...assets].map(file => '/' + file)] };
            this.emitFile({ type: 'asset', fileName: 'feeding-sw.js', source: 'const FEEDING_BUILD = ' + JSON.stringify(config) + ';\n' + worker });
        },
    }],
    build: { outDir: '../dist/client', emptyOutDir: true, rollupOptions: { input: { main: resolve(root, 'index.html'), feeding: resolve(root, 'feeding.html') } } },
    server: { host: 'localhost', port: 5173, strictPort: true, fs: { allow: [fileURLToPath(new URL('../', import.meta.url))], deny: ['**/.generated/**','**/.vercel/**','**/api/**','**/.env', '**/.env.*', '**/.local/**', '**/.git/**', '**/server/**', '**/scripts/**', '**/adapters/**', '**/config/**', '**/core/**', '**/dovetail.config.ts', '**/modules/**/module.config.ts', '**/modules/**/server/**', '**/modules/server.ts', '**/db/**', '**/tests/**', '**/e2e/**', '**/bun.lock'] }, proxy: { '/api': backend, '/dovetail-storage': backend, ...(itPath ? { [itPath + '/session']: backend } : {}) } },
});
