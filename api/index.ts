// The only deployed function; construction is inert and secrets are read at first explicit request.
import definitions from '../.generated/server-modules.ts';
import { createModuleRegistry } from '../core/modules/registry.ts';
import { createServer } from '../server/factory.ts';
import { createVercelHandler } from '../adapters/hosting/vercel/adapter.ts';
import { readFile } from 'node:fs/promises';
export default createVercelHandler({ initialize: () => createServer(process.env, { host: 'vercel', dependencies: { registry: async () => createModuleRegistry(definitions) } }), shell: feeding => readFile(new URL(feeding ? '../dist/client/feeding.html' : '../dist/client/index.html', import.meta.url), 'utf8') });
