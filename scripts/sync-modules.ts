// Explicit metadata synchronization; files remain authoritative and no migration is run.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverModules } from '../core/lib/modules.ts';
import { feedingRegistry } from '../modules/feeding/profile.ts';
import { createModuleRegistry } from '../core/modules/registry.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { ConfigurationError } from '../core/errors/index.ts';
export async function syncModules(env: Record<string, string | undefined> = process.env) {
    if (!env.DATABASE_URL)
        throw new ConfigurationError('DATABASE_URL is required for module synchronization');
    const database = createPostgresAdapter({ url: env.DATABASE_URL, schema: env.DOVETAIL_DATABASE_SCHEMA ?? 'public' });
    try {
        const registry = await discoverModules(fileURLToPath(new URL('../modules/', import.meta.url)));
        return (env.DOVETAIL_SITE_PROFILE === 'feeding' ? feedingRegistry(registry) : createModuleRegistry(registry.definitions().filter(module => module.id !== 'feeding'))).synchronize(database);
    }
    finally {
        await database.close();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await syncModules()));
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Module synchronization failed; credentials withheld.');
        process.exitCode = 1;
    }
}
