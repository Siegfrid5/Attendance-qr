// Shared explicit infrastructure composition. Hosts own listening; requests never receive owner credentials.
import type { DatabaseAdapter, DatabaseAdapterOptions } from '../core/lib/db.ts';
import type { ModuleRegistry } from '../core/modules/registry.ts';
import type { StorageAdapter } from '../adapters/storage/storage.interface.ts';
import type { AppOptions } from './runtime.ts';
import defaults from '../dovetail.config.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { createSupabaseStorage } from '../adapters/storage/supabase.adapter.ts';
import { createLocalStorage } from '../adapters/storage/local.adapter.ts';
import { disabledStorage } from '../adapters/storage/disabled.adapter.ts';
import { discoverModules } from '../core/lib/modules.ts';
import { validateConfig, resolveLimits } from '../core/lib/validate.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { readOverwatchPolicy } from '../core/auth/overwatch-policy.ts';
import { assertPrivateSchema } from '../scripts/database-privileges.ts';
import { createCloudflareAccess } from '../core/auth/cloudflare-access.ts';
import { createDirectOverwatchAccess } from '../core/auth/overwatch-access.ts';
import type { AccessVerifier } from '../core/auth/cloudflare-access.ts';
import { createModuleRegistry } from '../core/modules/registry.ts';
import { createApp } from './app.ts';
import { fileURLToPath } from 'node:url';
import moduleRoutes from '../modules/server.ts';
import { feedingConfig, feedingRegistry } from '../modules/feeding/profile.ts';
import { createFeedingKeys } from '../modules/feeding/server/keys.ts';
export type ServerEnvironment = Record<string, string | undefined>;
export interface ServerDependencies {
    database?: (options: DatabaseAdapterOptions) => DatabaseAdapter;
    registry?: () => Promise<ModuleRegistry>;
    storage?: (options: {
        kind: string;
        env: ServerEnvironment;
        origin: string;
        secret: string;
        maximumBytes: number;
    }) => StorageAdapter;
}
export interface ServerFactoryOptions {
    host?: 'native' | 'vercel';
    dependencies?: ServerDependencies;
}
export async function createServer(env: ServerEnvironment, options: ServerFactoryOptions = {}): Promise<ComposedServer> {
    if (!env.DATABASE_URL)
        throw new ConfigurationError('DATABASE_URL is required for runtime; owner URL is never substituted');
    const isFeeding = env.DOVETAIL_SITE_PROFILE === 'feeding';
    if (env.DOVETAIL_SITE_PROFILE && !isFeeding) throw new ConfigurationError('Unknown Dovetail site profile');
    const host = options.host ?? 'native', deps = options.dependencies ?? {}, config = validateConfig({ ...(isFeeding ? feedingConfig(defaults) : defaults), overwatch: {
        ...defaults.overwatch,
        mode: env.DOVETAIL_OVERWATCH_MODE ?? defaults.overwatch.mode,
        duty: env.DOVETAIL_RUNTIME_DUTY ?? defaults.overwatch.duty,
        ...(env.DOVETAIL_INSTALLATION_ID !== undefined ? { installationId: env.DOVETAIL_INSTALLATION_ID } : {}),
        ...(env.DOVETAIL_MANAGEMENT_AUDIENCE !== undefined ? { audience: env.DOVETAIL_MANAGEMENT_AUDIENCE } : {}),
        ...(env.DOVETAIL_OVERWATCH_GATEWAY !== undefined ? { gateway: env.DOVETAIL_OVERWATCH_GATEWAY } : {}),
    } });
    const itEnabled = config.overwatch.mode === 'local' || config.overwatch.duty === 'head';
    if (isFeeding && config.overwatch.mode !== 'headless') throw new ConfigurationError('The feeding profile requires headless Overwatch');
    if (!itEnabled && ['IT_LOGIN_SECRET', 'IT_TOTP_SECRET', 'IT_LOGIN_PATH', 'IT_CREDENTIAL_GENERATION'].some(key => !!env[key]))
        throw new ConfigurationError('Remove IT credentials from a headless or wireless public runtime');
    if (config.overwatch.gateway !== 'cloudflare' && ['CLOUDFLARE_ACCESS_ISSUER', 'CLOUDFLARE_ACCESS_AUDIENCE', 'CLOUDFLARE_ORIGIN_SECRET'].some(function present(key): boolean { return !!env[key]; }))
        throw new ConfigurationError('Cloudflare credentials require the explicit Cloudflare head profile');
    let access: AccessVerifier | undefined;
    if (config.overwatch.duty === 'head') {
        if (config.overwatch.gateway === 'cloudflare') access = createCloudflareAccess({ issuer: env.CLOUDFLARE_ACCESS_ISSUER ?? '',
            audience: env.CLOUDFLARE_ACCESS_AUDIENCE ?? '', origin: env.APP_ORIGIN ?? '', originSecret: env.CLOUDFLARE_ORIGIN_SECRET ?? '' });
        else access = createDirectOverwatchAccess(env.APP_ORIGIN ?? '');
    }
    if (config.overwatch.duty === 'head') config.session.cookie = { ...config.session.cookie, name: '__Host-dovetail_overwatch' };
    if (env.DOVETAIL_STORAGE_ADAPTER)
        config.adapters.storage = env.DOVETAIL_STORAGE_ADAPTER;
    const mode = host === 'vercel' ? 'production' : env.NODE_ENV === 'development' ? 'development' : 'production', origin = env.APP_ORIGIN ?? (mode === 'development' ? 'http://localhost:5173' : '');
    let parsed: URL;
    try {
        parsed = new URL(origin);
    }
    catch {
        throw new ConfigurationError('Explicit canonical secure application origin required');
    }
    if (parsed.origin !== origin || mode === 'production' && parsed.protocol !== 'https:' || mode === 'development' && parsed.protocol === 'http:' && parsed.hostname !== 'localhost')
        throw new ConfigurationError('Explicit canonical secure application origin required');
    if (env.DEV_INSECURE_LOCALHOST === 'true') {
        if (mode !== 'development' || parsed.protocol !== 'http:' || parsed.hostname !== 'localhost')
            throw new ConfigurationError('Insecure development cookies require explicit http://localhost development');
        config.session.cookie = { ...config.session.cookie, name: 'dovetail_session', secure: false };
        config.session.development.insecureLocalhost = true;
    }
    validateConfig(config);
    const databaseOnly = isFeeding && config.adapters.storage === 'none';
    if (host === 'vercel' && !databaseOnly && config.adapters.storage !== 'supabase')
        throw new ConfigurationError('Vercel requires private Supabase Storage; local disk is not durable');
    const schema = env.DOVETAIL_DATABASE_SCHEMA ?? 'public';
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
        throw new ConfigurationError('Invalid runtime schema');
    const poolSize = Number(env.DATABASE_POOL_SIZE ?? 1);
    if (!Number.isSafeInteger(poolSize) || poolSize < 1 || poolSize > 1000)
        throw new ConfigurationError('DATABASE_POOL_SIZE must be an integer from 1 to 1000');
    const database = (deps.database ?? createPostgresAdapter)({ url: env.DATABASE_URL, schema, max: poolSize });
    try {
        const policy = await readOverwatchPolicy(database, config.overwatch.installationId);
        const [identity] = await database.execute<{ duty: string }>('SELECT overwatch_runtime_duty() AS duty');
        const expectedDuty = config.overwatch.mode === 'local' ? 'local' : config.overwatch.duty;
        if (policy.mode !== config.overwatch.mode || identity?.duty !== expectedDuty || config.overwatch.duty === 'head' &&
            (policy.managementAudience !== config.overwatch.audience || policy.gatewayProfile !== config.overwatch.gateway))
            throw new ConfigurationError('Deployment mode, database duty, management audience or gateway profile differs from owner policy');
        // Storage secret keys resolve to service_role; BYPASSRLS must have no application object grants to bypass.
        if (config.overwatch.mode === 'wireless') await assertPrivateSchema(database, schema);
        const discovered = await (deps.registry ?? (() => discoverModules(fileURLToPath(new URL('../modules/', import.meta.url)))))();
        const registry = isFeeding ? feedingRegistry(discovered) : createModuleRegistry(discovered.definitions().filter(definition => definition.id !== 'feeding' && (itEnabled || definition.id !== 'it-dashboard')));
        const feeding = isFeeding ? await createFeedingKeys(env.FEEDING_SIGNING_KEY ?? '', env.FEEDING_QUEUE_KEY ?? '') : undefined;
        const secret = env.SESSION_SECRET ?? '', storageOptions = { kind: config.adapters.storage, env, origin, secret, maximumBytes: resolveLimits(config.limits).storage.maximumFileBytes ?? 10485760 };
        let storage: StorageAdapter;
        if (databaseOnly) storage = disabledStorage;
        else if (deps.storage) storage = deps.storage(storageOptions);
        else if (config.adapters.storage === 'local')
            storage = createLocalStorage({ root: env.DOVETAIL_STORAGE_ROOT ?? '', secret, origin, maximumBytes: storageOptions.maximumBytes });
        else if (config.adapters.storage === 'supabase')
            storage = createSupabaseStorage({ url: env.SUPABASE_URL ?? '', secretKey: env.SUPABASE_STORAGE_SECRET_KEY ?? '', bucket: env.SUPABASE_STORAGE_BUCKET ?? '' });
        else throw new ConfigurationError('Storage adapter is not implemented');
        const appOptions: AppOptions = { database, config, registry, storage, sessionSecret: secret, it: itEnabled ? { loginSecret: env.IT_LOGIN_SECRET ?? '', totpSecret: env.IT_TOTP_SECRET ?? '', loginPath: env.IT_LOGIN_PATH ?? '', generation: env.IT_CREDENTIAL_GENERATION } : undefined, access, origin, mode, storageOrigin: config.adapters.storage === 'supabase' ? env.SUPABASE_URL : undefined };
        const app = createApp({ ...appOptions, feeding, moduleRoutes: moduleRoutes.filter(route => route.id !== 'feeding' || isFeeding) });
        let closed = false;
        return { app, registry, feeding: isFeeding, itPath: appOptions.it?.loginPath, authorizeRequest: access, storageOrigin: appOptions.storageOrigin, origin, async close() {
                if (closed)
                    return;
                closed = true;
                await database.close();
            } };
    }
    catch (error) {
        try {
            await database.close();
        }
        catch (closeError) {
            throw new AggregateError([error, closeError], 'Server initialization and cleanup failed');
        }
        throw error;
    }
}
export interface ComposedServer {
    app: ReturnType<typeof createApp>;
    registry: ModuleRegistry;
    feeding: boolean;
    itPath: string | undefined;
    authorizeRequest?: AccessVerifier;
    storageOrigin: string | undefined;
    origin: string;
    close(): Promise<void>;
}
export function lazyServer<T>(initialize: () => Promise<T>): () => Promise<T> {
    let pending: Promise<T> | undefined;
    return () => {
        if (!pending)
            pending = Promise.resolve().then(initialize).catch(error => { pending = undefined; throw error; });
        return pending;
    };
}
