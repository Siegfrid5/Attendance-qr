// Explicit integration-test command. It works with any dedicated Postgres URL.
import { spawnSync } from 'node:child_process';
if (!process.env.TEST_DATABASE_URL) {
  console.error('TEST_DATABASE_URL is required for bun run test:db. Docker is optional; see README.');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['test', 'tests/postgres'], { stdio: 'inherit', env: process.env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
