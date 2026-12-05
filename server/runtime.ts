// A shared pool/registry/storage; each request gets its own logger, hooks and service context.
import type { Context } from '../core/lib/http.ts';
import type { Database } from '../core/lib/db.ts';
import type { DovetailConfig, HttpInput, HttpInputKind } from '../core/lib/validate.ts';
import type { ModuleRegistry, ModuleDefinition } from '../core/modules/registry.ts';
import type { StorageAdapter } from '../adapters/storage/storage.interface.ts';
import type { ServerModule } from './modules.ts';
import type { ItCredentials } from '../core/auth/login.ts';
import type { BridgeResult } from '../core/logging/session-bridge.ts';
import type { AccessVerifier } from '../core/auth/cloudflare-access.ts';
import { validateConfig, resolveLimits, validateHttpInput } from '../core/lib/validate.ts';
import { createLogger } from '../core/logging/logger.ts';
import { createSessionManager } from '../core/session/session-manager.ts';
import { createSessionBridge } from '../core/logging/session-bridge.ts';
import { createAccountService } from '../core/accounts/account.service.ts';
import { createPostService } from '../core/posts/post.service.ts';
import { createUploadService } from '../core/storage/uploads.ts';
import { createPostCleanup } from '../core/storage/cleanup.ts';
import { createAuthenticationService, createPasswordWork, validateItCredentials } from '../core/auth/login.ts';
import { createRateLimiter } from '../core/rate-limits/limiter.ts';
import { normalizeIp } from '../core/lib/security.ts';
import { readCredentials } from '../core/session/cookies.ts';
import { effectiveActions } from '../core/rbac/policy-engine.ts';
import { assertOrigin, createPreAuth, boundedJson } from './middleware/security.ts';
import { ConfigurationError, RateLimitError, AuthorizationError, InputValidationError } from '../core/errors/index.ts';
import { readOverwatchPolicy } from '../core/auth/overwatch-policy.ts';
import { checkedItStorage } from './middleware/it-files.ts';
import type { FeedingKeys } from '../modules/feeding/server/keys.ts';
export interface HostingContext {
    clientIp?: string | null;
}
export interface AppOptions {
    moduleRoutes?: readonly ServerModule[];
    feeding?: FeedingKeys;
    database: Database;
    config: DovetailConfig;
    registry: ModuleRegistry;
    storage: StorageAdapter;
    sessionSecret: string;
    it?: ItCredentials;
    access?: AccessVerifier;
    origin: string;
    mode?: 'development' | 'production';
    storageOrigin?: string;
}
export type ServerEnv = {
    Bindings: HostingContext;
    Variables: {
        services: RequestServices;
        moduleId?: string;
        session?: BridgeResult;
        suppressSessionCookies?: boolean;
    };
};
export type ServerContext = Context<ServerEnv>;
export interface ModuleDescriptor {
    id: string;
    name: string;
    route: string;
    dataTypes: import('../core/modules/registry.ts').DataType[];
    maximumBytes: number;
    display?: ModuleDefinition['display'];
    actions: string[];
    publicRead: boolean;
}
export function createRuntime(options: AppOptions) {
    const config = validateConfig(options.config), limits = resolveLimits(config.limits), origin = new URL(options.origin).origin, mode = options.mode ?? 'production';
    if (origin !== options.origin || mode === 'production' && new URL(origin).protocol !== 'https:' || mode === 'development' && new URL(origin).protocol === 'http:' && new URL(origin).hostname !== 'localhost')
        throw new ConfigurationError('Explicit canonical secure application origin required');
    if (options.storageOrigin && (new URL(options.storageOrigin).origin !== options.storageOrigin || new URL(options.storageOrigin).protocol !== 'https:'))
        throw new ConfigurationError('Canonical HTTPS storage origin required');
    const itEnabled = config.overwatch.mode === 'local' || config.overwatch.duty === 'head';
    if (itEnabled) {
        if (!options.it) throw new ConfigurationError('Enabled Overwatch requires private IT credentials');
        validateItCredentials(options.it);
    } else if (options.it) throw new ConfigurationError('Site runtime must not retain IT credentials');
    if (config.overwatch.duty === 'head' && !options.access) throw new ConfigurationError('Private head requires configured origin admission');
    if (options.it && options.registry.definitions().some(m => m.route === options.it?.loginPath))
        throw new ConfigurationError('IT login path collides with a module');
    const limiter = createRateLimiter({ database: options.database, secret: options.sessionSecret });
    const passwordWork = createPasswordWork(config);
    const preAuth = createPreAuth({ secret: options.sessionSecret, origin, seconds: config.http.preAuthSeconds, secure: config.session.cookie.secure });
    const runtime = { ...options, config, origin, mode, limiter, preAuth, itEnabled,
        forRequest(clientIp: string | null, operatorRef: string | null = null) {
            if (config.overwatch.duty === 'head' && (config.overwatch.gateway === 'direct' ? operatorRef !== null : !/^[a-f0-9]{64}$/.test(operatorRef ?? '')))
                throw new AuthorizationError('DENY_PROTECTED_IT');
            let bound: BridgeResult | undefined, boundToken: string | null = null;
            const requestStorage = checkedItStorage(options.storage, function itSubject() {
                return bound?.actor?.role === 'IT' && bound.session ? { session: bound.session, token: boundToken } : null;
            }, options.sessionSecret, origin, config.session.transport);
            const ip = normalizeIp(clientIp);
            const logger = createLogger({ database: options.database, config, operatorRef, admit: async (tx, event) => {
                    const policy = limits.logging[event.kind as import('../core/logging/logger.ts').LimitableKind];
                    return (await limiter.consume(tx, 'audit:' + event.kind, event.actorUid ?? normalizeIp(event.ip) ?? 'unknown', { windowSeconds: limits.requests.windowSeconds, maximum: policy.perWindow })).allowed;
                } });
            const sessions = createSessionManager({ database: options.database, config, logger, admitGuest: async (tx) => { const r = limits.requests.guestCreation; return (await limiter.consume(tx, 'guest', ip ?? 'unknown', { windowSeconds: r.windowSeconds, maximum: r.perKey })).allowed; } });
            const bridge = createSessionBridge({ sessions, config, secret: options.sessionSecret, mode, origin });
            const accounts = createAccountService({ database: options.database, config, logger, feedingStaff: !!options.feeding }), posts = createPostService({ database: options.database, config, registry: options.registry, storage: requestStorage, logger });
            const uploads = createUploadService({ database: options.database, config, registry: options.registry, storage: requestStorage, posts });
            const cleanup = createPostCleanup({ database: options.database, config, secret: options.sessionSecret, logger });
            const auth = createAuthenticationService({ database: options.database, config, logger, sessions, limiter, it: options.it, passwordWork, staffOnly: !!options.feeding });
            return { logger, sessions, bridge, accounts, posts, uploads, cleanup, auth, ip, operatorRef,
                bindSession(session: BridgeResult, token: string | null): void { bound = session; boundToken = token; } };
        },
        async admission(ip: string | null) {
            const policy = await readOverwatchPolicy(options.database, config.overwatch.installationId);
            if (policy.mode !== config.overwatch.mode || config.overwatch.duty === 'head' &&
                (policy.managementAudience !== config.overwatch.audience || policy.gatewayProfile !== config.overwatch.gateway))
                throw new ConfigurationError('Runtime placement changed; activate the reviewed deployment configuration');
            const d = await limiter.check('request', normalizeIp(ip) ?? 'unknown', { windowSeconds: limits.requests.windowSeconds, maximum: limits.requests.perKey });
            if (!d.allowed)
                throw new RateLimitError(d.retryAfter);
        },
    };
    return runtime;
}
export type Runtime = ReturnType<typeof createRuntime>;
// Transport helpers need configuration/origin; domain services own data and authority.
export type HttpRuntime = Pick<Runtime, 'config' | 'origin' | 'feeding'>;
export type RequestServices = ReturnType<Runtime['forRequest']>;
export const services = (c: ServerContext): RequestServices => c.get('services');
export async function resolveSession(c: ServerContext, r: HttpRuntime, publicAccess = false): Promise<BridgeResult> {
    if (r.config.session.transport === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method))
        assertOrigin(c.req.raw, r.origin);
    const result = await services(c).bridge(c.req.raw, { publicAccess: publicAccess && !r.feeding && r.config.overwatch.duty !== 'head', clientIp: services(c).ip, operatorRef: services(c).operatorRef });
    if (r.feeding && (!result.session?.accountUid || result.actor?.role !== 'admin' && result.actor?.role !== 'member'))
        throw new AuthorizationError('DENY_INVALID_ACTOR');
    services(c).bindSession(result, credentials(c, r));
    c.set('session', result);
    for (const cookie of c.get('suppressSessionCookies') ? [] : result.cookies)
        c.header('set-cookie', cookie, { append: true });
    return result;
}
export const actorContext = (session: BridgeResult) => ({ actorUid: session.actor?.uid ?? null, sessionId: session.session?.id ?? null, ip: session.context.ip, operatorRef: session.context.operatorRef });
export async function requireIt(c: ServerContext, r: HttpRuntime): Promise<BridgeResult> {
    const session = await resolveSession(c, r);
    if (session.actor?.role !== 'IT')
        throw new AuthorizationError('DENY_PROTECTED_IT');
    return session;
}
export function body<K extends HttpInputKind>(c: ServerContext, r: Pick<Runtime, 'config'>, auth: boolean, kind: K): Promise<HttpInput<K>>;
export function body(c: ServerContext, r: Pick<Runtime, 'config'>, auth?: boolean, kind?: HttpInputKind): Promise<unknown>;
export async function body(c: ServerContext, r: Pick<Runtime, 'config'>, auth = false, kind?: HttpInputKind): Promise<unknown> {
    const input = await boundedJson(c.req.raw, auth ? r.config.http.authBodyBytes : r.config.http.jsonBodyBytes);
    return kind ? validateHttpInput(kind, input) : input;
}
export function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new InputValidationError('Object required');
    return value as Record<string, unknown>;
}
export function send(c: ServerContext, data: unknown, status = 200): Response { return c.json({ data }, status as 200); }
export const credentials = (c: ServerContext, r: Pick<Runtime, 'config'>): string | null => readCredentials(c.req.raw, r.config.session);
export function describeModule(module: ModuleDefinition, session: BridgeResult, r: Pick<Runtime, 'config' | 'itEnabled'>): ModuleDescriptor | null {
    if (!r.itEnabled && module.id === 'it-dashboard') return null;
    const actor = session.actor ?? { role: 'view-only' as const, subset: null };
    let actions = effectiveActions(actor, module.id, r.config);
    if (actor.role !== 'IT' && module.permissions && Object.hasOwn(module.permissions, actor.role))
        actions = actions.filter(a => module.permissions![actor.role]!.includes(a));
    if (actor.role !== 'IT' && !actions.includes('view') || !session.actor && (!module.publicRead || module.session) || module.session?.authenticated && !session.session?.accountUid)
        return null;
    return { id: module.id, name: module.name, route: module.route, dataTypes: module.dataTypes ?? [], maximumBytes: module.maximumBytes ?? 0, display: module.display, actions, publicRead: !!module.publicRead };
}
