// Injected fetch application. Importing it opens no listener or infrastructure connection.
import { createHttpApp, secureHeaders } from '../core/lib/http.ts';
import type { ServerEnv, AppOptions } from './runtime.ts';
import { createRuntime } from './runtime.ts';
import { registerAuth } from './routes/auth.routes.ts';
import { registerAccounts } from './routes/accounts.routes.ts';
import { registerPosts } from './routes/posts.routes.ts';
import { registerModules } from './routes/modules.routes.ts';
import { registerOverwatch } from './routes/overwatch.routes.ts';
import { cookieHeader } from '../core/session/cookies.ts';
import { AuthenticationError, SessionError, CsrfError, AuthorizationError, InputValidationError, HttpInputError, AccountNotFoundError, PostNotFoundError, AccountConflictError, AccountSlotError, PostConflictError, CleanupConflictError, RateLimitError, AdmissionError, StorageQuotaError, GuestCapacityError, StorageError, PasswordError } from '../core/errors/index.ts';
import { timedUpload } from './middleware/upload.ts';
import { reportRequestFailure } from './diagnostics.ts';
import { registerServerModules } from './modules.ts';
import { registerItFiles } from './middleware/it-files.ts';
import { createConcurrencyGuard } from './middleware/concurrency.ts';
import { registerFeedingAuth } from '../modules/feeding/server/devices.ts';
export function createApp(options: AppOptions) {
    const r = createRuntime(options), app = new createHttpApp<ServerEnv>();
    app.use('*', secureHeaders({ contentSecurityPolicy: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'blob:', ...(options.storageOrigin ? [options.storageOrigin] : [])], connectSrc: ["'self'", ...(options.storageOrigin ? [options.storageOrigin] : [])], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'self'"] } }));
    app.use('*', createConcurrencyGuard(r.config.http.maximumConcurrentRequests));
    app.use('*', async (c, next) => { const operatorRef = r.access ? await r.access(c.req.raw) : null; c.set('services', r.forRequest(c.env?.clientIp ?? null, operatorRef)); c.header('cache-control', 'private, no-store'); await r.admission(c.get('services').ip); await next(); });
    app.onError(async (error, c) => {
        let status = 500, code = 'INTERNAL_ERROR', message = 'Request failed';
        if (error instanceof HttpInputError) {
            status = error.status;
            code = 'INVALID_REQUEST';
            message = error.message;
        }
        else if (error instanceof AuthenticationError || error instanceof SessionError) {
            status = 401;
            code = error instanceof AuthenticationError ? 'INVALID_CREDENTIALS' : 'UNAUTHENTICATED';
            message = error instanceof AuthenticationError ? 'Invalid credentials' : 'Session required';
            if (error instanceof SessionError && !c.get('suppressSessionCookies'))
                c.header('set-cookie', cookieHeader(null, null, r.config.session, { mode: r.mode, origin: r.origin }), { append: true });
        }
        else if (error instanceof CsrfError || error instanceof AuthorizationError) {
            status = 403;
            code = 'FORBIDDEN';
            message = 'Access denied';
        }
        else if (error instanceof InputValidationError) {
            status = 400;
            code = 'INVALID_INPUT';
            message = error.message;
        }
        else if (error instanceof PostNotFoundError || error instanceof AccountNotFoundError) {
            status = 404;
            code = 'NOT_FOUND';
            message = 'Not found';
        }
        else if (error instanceof AccountConflictError || error instanceof AccountSlotError || error instanceof PostConflictError || error instanceof CleanupConflictError) {
            status = 409;
            code = 'CONFLICT';
            message = error.message;
        }
        else if (error instanceof RateLimitError) {
            status = 429;
            code = 'RATE_LIMITED';
            message = 'Request limit reached';
            c.header('retry-after', String(error.retryAfter));
        }
        else if (error instanceof AdmissionError || error instanceof GuestCapacityError || error instanceof PasswordError) {
            status = 503;
            code = 'TEMPORARILY_UNAVAILABLE';
            message = 'Service temporarily unavailable';
            c.header('retry-after', '1');
        }
        else if (error instanceof StorageQuotaError) {
            status = 409;
            code = 'STORAGE_QUOTA';
            message = 'Storage quota exhausted';
        }
        else if (error instanceof StorageError) {
            status = 400;
            code = 'STORAGE_ERROR';
            message = 'Storage operation failed';
        }
        const requestId = status >= 500 ? await reportRequestFailure(c, r, error) : undefined;
        return c.json({ error: { code, message, ...(requestId ? { requestId } : {}), ...(error instanceof AuthorizationError ? { reason: error.reason } : {}), ...(error instanceof PostConflictError ? { expectedRevision: error.expectedRevision, actualRevision: error.actualRevision } : {}) } }, status as 500);
    });
    const capabilityStorage = options.storage as import('../adapters/storage/storage.interface.ts').StorageAdapter & {
        handle?: (request: Request) => Promise<Response>;
    };
    if (capabilityStorage.handle && !r.feeding)
        app.all('/dovetail-storage', async (c) => {
            const timed = timedUpload(c.req.raw, r.config.http.uploadTimeoutMs);
            try {
                return await capabilityStorage.handle!(timed.request);
            }
            finally {
                timed.close();
            }
        });
    registerAuth(app, r);
    registerAccounts(app, r);
    if (r.feeding) registerFeedingAuth(app, r);
    else registerPosts(app, r);
    registerModules(app, r);
    if (r.itEnabled) { registerOverwatch(app, r); registerItFiles(app, r); }
    registerServerModules(app, r, options.moduleRoutes ?? []);
    app.notFound(c => c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));
    return app;
}
export type Application = ReturnType<typeof createApp>;
