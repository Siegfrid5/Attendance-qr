import { expect, test } from 'bun:test';
import { createHttpApp, secureHeaders } from '../../core/lib/http.ts';
import { createConcurrencyGuard } from '../../server/middleware/concurrency.ts';
import type { ServerEnv } from '../../server/runtime.ts';
import { createApp } from '../../server/app.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { AuthorizationError } from '../../core/errors/index.ts';
import type { Database } from '../../core/lib/db.ts';
import { phase5Config, secret, itCredentials } from '../helpers/phase5.ts';
import { memoryStorage } from '../helpers/phase4.ts';

async function immediate<T>(operation: T | PromiseLike<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            operation,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Expected immediate admission decision')), 1000); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

test('concurrency admission shares capacity across routes and rejects before downstream work', async function saturation(): Promise<void> {
    const app = new createHttpApp<ServerEnv>();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let downstreamCalls = 0, errors = 0;
    app.use('*', secureHeaders());
    app.use('*', createConcurrencyGuard(1));
    app.use('*', async function downstream(_c, next): Promise<void> { downstreamCalls++; await next(); });
    app.get('/held', async c => { entered.resolve(); await release.promise; return c.json({ data: 'finished' }); });
    app.get('/next', c => c.json({ data: 'next' }));
    app.onError((_error, c) => { errors++; return c.json({ error: 'unexpected' }, 500); });

    const held = app.request('/held');
    await entered.promise;
    try {
        const response = await immediate(app.request('/next'));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: { code: 'TEMPORARILY_UNAVAILABLE', message: 'Service temporarily unavailable' } });
        expect(response.headers.get('retry-after')).toBe('1');
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(downstreamCalls).toBe(1);
        expect(errors).toBe(0);
    } finally {
        release.resolve();
        expect((await held).status).toBe(200);
    }
    expect((await immediate(app.request('/next'))).status).toBe(200);
    expect(downstreamCalls).toBe(2);
});

test('concurrency admission retains capacity through post-handler observers and error handling', async function completion(): Promise<void> {
    const app = new createHttpApp<ServerEnv>();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const errorEntered = Promise.withResolvers<void>(), errorRelease = Promise.withResolvers<void>();
    app.use('*', createConcurrencyGuard(1));
    app.use('/observed', async function observer(_c, next): Promise<void> {
        await next();
        entered.resolve();
        await release.promise;
    });
    app.get('/observed', c => c.json({ data: 'committed' }));
    app.get('/error', () => { throw new Error('Injected failure'); });
    app.get('/next', c => c.json({ data: 'next' }));
    app.onError(async (_error, c) => { errorEntered.resolve(); await errorRelease.promise; return c.json({ error: 'safe' }, 500); });

    const observed = app.request('/observed');
    await entered.promise;
    try {
        expect((await immediate(app.request('/next'))).status).toBe(503);
    } finally {
        release.resolve();
        expect((await observed).status).toBe(200);
    }

    const failed = app.request('/error');
    await errorEntered.promise;
    try {
        expect((await immediate(app.request('/next'))).status).toBe(503);
    } finally {
        errorRelease.resolve();
        expect((await failed).status).toBe(500);
    }
    expect((await immediate(app.request('/next'))).status).toBe(200);
});

test('an aborted request signal does not release capacity while its work is still running', async function abortedSignal(): Promise<void> {
    const app = new createHttpApp<ServerEnv>();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    app.use('*', createConcurrencyGuard(1));
    app.get('/held', async c => { entered.resolve(); await release.promise; return c.json({ aborted: c.req.raw.signal.aborted }); });
    app.get('/next', c => c.json({ data: 'next' }));
    const controller = new AbortController();
    const held = app.fetch(new Request('http://localhost/held', { signal: controller.signal }));
    await entered.promise;
    try {
        controller.abort();
        expect((await immediate(app.request('/next'))).status).toBe(503);
    } finally {
        release.resolve();
        expect(await (await held).json()).toEqual({ aborted: true });
    }
    expect((await immediate(app.request('/next'))).status).toBe(200);
});

test('null disables admission limits and separately composed applications own independent capacity', async function independent(): Promise<void> {
    for (const maximum of [null, 1]) {
        const app = new createHttpApp<ServerEnv>(), other = new createHttpApp<ServerEnv>();
        const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        app.use('*', createConcurrencyGuard(maximum));
        other.use('*', createConcurrencyGuard(maximum));
        app.get('/held', async c => { entered.resolve(); await release.promise; return c.text('finished'); });
        app.get('/next', c => c.text('next'));
        other.get('/next', c => c.text('other'));
        const held = app.request('/held');
        await entered.promise;
        try {
            expect((await immediate(other.request('/next'))).status).toBe(200);
            expect((await immediate(app.request('/next'))).status).toBe(maximum === null ? 200 : 503);
        } finally {
            release.resolve();
            await held;
        }
    }
});

test('application overload bypasses access verification and database diagnostics', async function applicationAdmission(): Promise<void> {
    const config = phase5Config();
    config.http.maximumConcurrentRequests = 1;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let accessCalls = 0, databaseCalls = 0;
    const database: Database = {
        async execute<Row extends object>(): Promise<Row[]> { databaseCalls++; throw new Error('Database must remain unused'); },
        async transaction<T>(): Promise<T> { databaseCalls++; throw new Error('Database must remain unused'); },
        async nextCounter(): Promise<bigint> { databaseCalls++; throw new Error('Database must remain unused'); },
    };
    const app = createApp({
        config, database, registry: createModuleRegistry([]), storage: memoryStorage(1024).storage,
        it: itCredentials, sessionSecret: secret, origin: 'http://localhost', mode: 'development',
        async access(): Promise<never> {
            accessCalls++;
            if (accessCalls === 1) { entered.resolve(); await release.promise; }
            throw new AuthorizationError('DENY_PROTECTED_IT');
        },
    });
    const held = app.request('/api/modules');
    await entered.promise;
    try {
        const response = await immediate(app.request('/api/modules'));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: { code: 'TEMPORARILY_UNAVAILABLE', message: 'Service temporarily unavailable' } });
        expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
        expect(accessCalls).toBe(1);
        expect(databaseCalls).toBe(0);
    } finally {
        release.resolve();
        expect((await held).status).toBe(403);
    }
    expect((await immediate(app.request('/api/modules'))).status).toBe(403);
    expect(accessCalls).toBe(2);
    expect(databaseCalls).toBe(0);
});
