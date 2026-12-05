import { test, expect } from 'bun:test';
import { api, changeSession, setCredentials } from '../../client/src/api/client.ts';
import { accountChanges } from '../../client/src/components/accounts.tsx';
import type { PublicAccount } from '../../core/accounts/account.model.ts';

test('obsolete responses and anonymous denials cannot invalidate current browser state', async (): Promise<void> => {
    const originalFetch = globalThis.fetch, originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const events = new EventTarget();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
    let expired = 0;
    events.addEventListener('dovetail:session-expired', () => { expired++; });
    try {
        for (const status of [200, 401]) {
            const sent = Promise.withResolvers<void>(), response = Promise.withResolvers<Response>();
            const headers: Headers[] = [];
            globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                headers.push(new Headers(init?.headers));
                if (headers.length === 1) { sent.resolve(); return response.promise; }
                return Response.json({ data: true });
            }) as typeof fetch;
            setCredentials('old-session', 'old-proof');
            const old = api('/pending').catch((error: unknown) => error);
            await sent.promise;
            setCredentials('new-session', 'new-proof');
            response.resolve(Response.json(status === 200 ? { data: 'old private response' } : { error: { code: 'UNAUTHENTICATED', message: 'Session required' } }, { status }));
            expect(await old).toMatchObject({ detail: { code: 'SESSION_CHANGED' } });
            await api('/current', 'POST', {});
            expect(headers[1].get('authorization')).toBe('Bearer new-session');
            expect(headers[1].get('x-csrf-token')).toBe('new-proof');
        }
        setCredentials(null, null);
        const pageReply = Promise.withResolvers<Response>(), pageSent = Promise.withResolvers<void>();
        globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
            if (input === '/login-page') { pageSent.resolve(); return pageReply.promise; }
            return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Session required' } }, { status: 401 });
        }) as typeof fetch;
        const page = api('/login-page'); await pageSent.promise;
        const denial = await api('/protected-modules').catch((error: unknown) => error);
        expect(denial).toMatchObject({ status: 401 });
        pageReply.resolve(Response.json({ data: 'login' }));
        expect(await page).toBe('login');
        expect(expired).toBe(0);
    } finally {
        globalThis.fetch = originalFetch; setCredentials(null, null);
        if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
        else Reflect.deleteProperty(globalThis, 'window');
    }
});

test('session replacement drains responses and rejects queued work belonging to the old identity', async (): Promise<void> => {
    const originalFetch = globalThis.fetch;
    const oldResponse = Promise.withResolvers<Response>(), sent = Promise.withResolvers<void>(), loginResponse = Promise.withResolvers<Response>(), loginSent = Promise.withResolvers<void>();
    const calls: { path: string; token: string | null }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const path = String(input); calls.push({ path, token: new Headers(init?.headers).get('authorization') });
        if (path === '/old') { sent.resolve(); return oldResponse.promise; }
        if (path === '/login') { loginSent.resolve(); return loginResponse.promise; }
        return Response.json({ data: true });
    }) as typeof fetch;
    try {
        setCredentials('old', null);
        const old = api('/old'); await sent.promise;
        const login = changeSession(async request => { await request('/login', 'POST', {}); setCredentials('new', null); });
        const next = api('/old-private-draft', 'POST', { data: 'old private draft' }).catch((error: unknown) => error);
        await Promise.resolve();
        expect(calls.map(call => call.path)).toEqual(['/old']);
        oldResponse.resolve(Response.json({ data: true })); await old; await loginSent.promise;
        expect(calls.map(call => call.path)).toEqual(['/old', '/login']);
        loginResponse.resolve(Response.json({ data: true })); await login;
        expect(await next).toMatchObject({ detail: { code: 'SESSION_CHANGED' } });
        expect(calls).toHaveLength(2);
        await api('/new');
        expect(calls[2]).toEqual({ path: '/new', token: 'Bearer new' });
        await expect(changeSession(async (): Promise<void> => { throw new Error('Failed logout'); })).rejects.toThrow('Failed logout');
        await api('/after-failure');
        expect(calls[3].token).toBe('Bearer new');
    } finally { globalThis.fetch = originalFetch; setCredentials(null, null); }
});

test('account forms send only changed fields and bind intentional security edits to observed state', (): void => {
    const original = { username: 'member', role: 'member', subset: null, status: 'active' } as PublicAccount;
    expect(accountChanges(original, { ...original, username: 'renamed' })).toEqual({ username: 'renamed' });
    expect(accountChanges(original, { ...original, password: 'new password' })).toEqual({ password: 'new password' });
    expect(accountChanges(original, { ...original, status: 'suspended' })).toEqual({ status: 'suspended', expected: { role: 'member', subset: null, status: 'active' } });
    expect(accountChanges(original, original)).toEqual({});
});
