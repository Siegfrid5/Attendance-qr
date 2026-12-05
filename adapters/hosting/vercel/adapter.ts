// Vercel-only header trust. The native adapter never uses this trust rule.
import type { ComposedServer } from '../../../server/factory.ts';
import { lazyServer } from '../../../server/factory.ts';
import { normalizeIp } from '../../../core/lib/security.ts';
export interface VercelHandlerOptions {
    initialize: () => Promise<Pick<ComposedServer, 'app' | 'registry' | 'itPath' | 'storageOrigin' | 'authorizeRequest'> & { feeding?: boolean }>;
    shell: (feeding?: boolean) => Promise<string>;
    trustedPlatform?: () => boolean;
}
export function vercelClientIp(request: Request): string | null { return normalizeIp(request.headers.get('x-vercel-forwarded-for')); }
export function createVercelHandler({ initialize, shell, trustedPlatform = () => process.env.VERCEL === '1' }: VercelHandlerOptions) {
    const ready = lazyServer(initialize);
    return { async fetch(request: Request): Promise<Response> {
            if (!trustedPlatform())
                return Response.json({ error: { code: 'HOST_UNAVAILABLE', message: 'Host unavailable' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
            try {
                const server = await ready(), url = new URL(request.url), path = url.pathname;
                if (server.authorizeRequest) await server.authorizeRequest(request);
                if (['GET', 'HEAD'].includes(request.method) && (path === server.itPath || server.registry.definitions().some(m => m.route === path) || server.feeding && path === '/')) {
                    const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: " + (server.storageOrigin ?? '') + "; connect-src 'self' " + (server.storageOrigin ?? '') + "; object-src 'none'; frame-ancestors 'none'; base-uri 'self'";
                    const camera = server.feeding && path === '/feeding' ? '(self)' : '()';
                    return new Response(request.method === 'HEAD' ? null : await shell(server.feeding), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000', 'permissions-policy': 'camera=' + camera + ', microphone=(), geolocation=()' } });
                }
                return await server.app.fetch(request, { clientIp: vercelClientIp(request) });
            }
            catch {
                return Response.json({ error: { code: 'HOST_UNAVAILABLE', message: 'Host unavailable' } }, { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '1' } });
            }
        } };
}
