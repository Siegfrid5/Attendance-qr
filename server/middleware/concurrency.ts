// Admission is local to one application instance; admitted work runs to completion.
import type { MiddlewareHandler } from '../../core/lib/http.ts';
import type { ServerEnv } from '../runtime.ts';

export function createConcurrencyGuard(maximum: number | null): MiddlewareHandler<ServerEnv> {
    let active = 0;
    return async function concurrencyGuard(c, next): Promise<Response | void> {
        if (maximum === null) {
            await next();
            return;
        }
        if (active >= maximum) {
            c.header('cache-control', 'private, no-store');
            c.header('retry-after', '1');
            return c.json({ error: { code: 'TEMPORARILY_UNAVAILABLE', message: 'Service temporarily unavailable' } }, 503);
        }
        active++;
        try {
            await next();
        } finally {
            active--;
        }
    };
}
