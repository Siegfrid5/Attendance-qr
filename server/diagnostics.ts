// Diagnostic failures never replace the original response or invoke audit observers.
import type { LoggerEvent } from '../core/logging/logger.ts';
import type { Runtime, ServerContext } from './runtime.ts';
import { DatabaseError } from '../core/errors/index.ts';
export async function reportRequestFailure(c: ServerContext, runtime: Runtime, error: unknown): Promise<string> {
    const requestId = crypto.randomUUID();
    const code = error instanceof DatabaseError ? 'database_error' : 'internal_error';
    const method = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(c.req.method) ? c.req.method.toLowerCase() : 'other';
    const moduleId = c.get('moduleId') ?? c.req.param('module');
    const module = runtime.registry.definitions().some(definition => definition.id === moduleId) ? moduleId : null;
    const session = c.get('session');
    const event: LoggerEvent = {
        kind: 'application_error', action: 'request_failed:' + method + ':' + code,
        targetUid: requestId, module, outcome: 'error',
        actorRole: session?.actor?.role, actorUid: session?.actor?.uid,
        sessionId: session?.session?.id, ip: c.get('services')?.ip,
    };
    try {
        const logger = c.get('services')?.logger;
        if (!logger) throw new Error('Request services unavailable');
        await runtime.database.transaction(tx => logger.append(tx, event));
    } catch {
        // Only fixed classifications and generated IDs are safe for the host fallback.
        console.error('[Diagnostics] Request failure could not be persisted', { requestId, module, method, code });
    }
    return requestId;
}
