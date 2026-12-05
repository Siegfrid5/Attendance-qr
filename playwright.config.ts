// Browser acceptance is explicit and outside Bun's tests/ discovery. Never capture credentials in traces.
import { defineConfig } from './e2e/lib/playwright.ts';
export default defineConfig({ testDir: './e2e', testMatch: '**/*.spec.ts', fullyParallel: false, workers: 1, retries: 0, timeout: 30000, reporter: 'list', use: { browserName: 'chromium', headless: true, trace: 'off', screenshot: 'off', video: 'off', permissions: [] } });
