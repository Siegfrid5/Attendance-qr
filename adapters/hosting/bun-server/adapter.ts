// Bun listener/static boundary. Never trusts client forwarding headers or serves source files.
import type { Application } from '../../../server/app.ts';
import type { ModuleRegistry } from '../../../core/modules/registry.ts';
import { realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { feedingInstallAssets } from '../../../modules/feeding/assets.ts';
export interface BunHostOptions {
    app: Pick<Application, 'fetch'>;
    registry: ModuleRegistry;
    itPath?: string;
    authorizeRequest?: (request: Request) => Promise<string | null>;
    port?: number;
    hostname?: string;
    clientRoot: string;
    storageOrigin?: string;
    feeding?: boolean;
}
export function startBunServer({ app, registry, itPath, authorizeRequest, port = 3000, hostname = 'localhost', clientRoot, storageOrigin, feeding }: BunHostOptions) {
    const root = resolve(clientRoot);
    const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: " + (storageOrigin ?? '') + "; connect-src 'self' " + (storageOrigin ?? '') + "; object-src 'none'; frame-ancestors 'none'; base-uri 'self'";
    return Bun.serve({ port, hostname, idleTimeout: 30, async fetch(request, server) {
            const url = new URL(request.url), path = url.pathname;
            if (authorizeRequest) {
                try { await authorizeRequest(request); }
                catch { return new Response('Access denied', { status: 403, headers: { 'cache-control': 'no-store' } }); }
            }
            if (path.startsWith('/api/') || path === itPath + '/session' || path === '/dovetail-storage')
                return app.fetch(request, { clientIp: server.requestIP(request)?.address ?? null });
            if (!['GET', 'HEAD'].includes(request.method))
                return new Response('Not found', { status: 404 });
            let target: string;
            const shell = path === itPath || registry.definitions().some(m => m.route === path) || feeding && path === '/';
            const installAsset = feedingInstallAssets.some(file => path === '/' + file);
            if (feeding && !shell && !installAsset && !path.startsWith('/assets/'))
                return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
            try {
                target = await realpath(resolve(root, shell ? feeding ? 'feeding.html' : 'index.html' : '.' + decodeURIComponent(path)));
                const rel = relative(await realpath(root), target);
                if (rel.startsWith('..') || isAbsolute(rel))
                    throw Error();
                const file = Bun.file(target);
                if (!await file.exists())
                    throw Error();
                const contentType = path === '/feeding.webmanifest' ? 'application/manifest+json' : file.type;
                const camera = feeding && path === '/feeding' ? '(self)' : '()';
                return new Response(request.method === 'HEAD' ? null : file, { headers: { 'content-type': contentType, 'cache-control': shell ? 'no-store' : installAsset ? 'no-cache' : 'public, max-age=31536000, immutable', 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=' + camera + ', microphone=(), geolocation=()' } });
            }
            catch {
                return new Response('Not found. Build the client before starting.', { status: 404, headers: { 'cache-control': 'no-store' } });
            }
        } });
}
