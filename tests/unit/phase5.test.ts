// Transport/configuration tests need no database or browser installation.
import { test, expect } from 'bun:test';
import { assertOrigin, createPreAuth, boundedJson } from '../../server/middleware/security.ts';
import { phase5Config, secret, itCredentials } from '../helpers/phase5.ts';
import { createPasswordWork, validateItCredentials } from '../../core/auth/login.ts';
import { normalizeIp, sameSecret } from '../../core/lib/security.ts';
import { validateConfig, resolveLimits } from '../../core/lib/validate.ts';
const origin = 'http://localhost';
test('unsafe cookie origins must have consistent same-origin evidence', () => {
    for (const headers of [{ origin: 'https://evil.example' }, { origin, 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, {}] as Record<string, string>[])
        expect(() => assertOrigin(new Request(origin, { headers }), origin)).toThrow();
    assertOrigin(new Request(origin, { headers: { origin } }), origin);
    assertOrigin(new Request(origin, { headers: { 'sec-fetch-site': 'same-origin' } }), origin);
});
test('pre-auth challenge is guest-independent, purpose-bound, expiring and rejects duplicate cookies', async () => { let clock = 1000; const proof = createPreAuth({ secret, origin, seconds: 300, secure: false, now: () => clock }), issued = await proof.issue(); const cookie = issued.cookie.split(';')[0], request = (headers: Record<string, string> = {}) => new Request(origin, { headers: { cookie, 'x-csrf-token': issued.token, ...headers } }); await proof.verify(request()); await expect(proof.verify(request({ cookie: cookie + '; ' + cookie }))).rejects.toThrow(); await expect(proof.verify(request({ 'x-csrf-token': issued.token + 'x' }))).rejects.toThrow(); clock += 300001; await expect(proof.verify(request())).rejects.toThrow(); expect(issued.cookie).toContain('HttpOnly'); expect(issued.cookie).not.toContain('Secure'); expect((await createPreAuth({ secret, origin: 'https://example.test', seconds: 300, secure: true }).issue()).cookie).toStartWith('__Host-dovetail_login='); });
test('bounded JSON validates actual bytes, encoding and media type', async () => { await expect(boundedJson(new Request(origin, { method: 'POST', body: '12345', headers: { 'content-type': 'application/json' } }), 4)).rejects.toThrow('large'); await expect(boundedJson(new Request(origin, { method: 'POST', body: '{}' }), 8)).rejects.toThrow('content type'); await expect(boundedJson(new Request(origin, { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } }), 8)).rejects.toThrow('Invalid'); });
test('password work has bounded concurrency and releases capacity after failure', async () => { const c = phase5Config(); c.http.maximumConcurrentHashes = 1; const work = createPasswordWork(c); let release!: () => void; const active = work.run(() => new Promise<void>(resolve => { release = resolve; })); await expect(work.run(async () => 0)).rejects.toThrow('capacity'); release(); await active; await expect(work.run(async () => { throw Error('injected'); })).rejects.toThrow(); expect(await work.run(async () => 1)).toBe(1); });
test('IP canonicalization ignores malformed addresses and secrets use byte comparisons', () => { expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1'); expect(normalizeIp('not an IP')).toBeNull(); expect(sameSecret(secret, secret)).toBe(true); expect(sameSecret(secret, secret + 'x')).toBe(false); expect(sameSecret(secret, null)).toBe(false); });
test('security defaults validate and authentication protections remain in unbounded profile', () => {
    expect(validateConfig(phase5Config())).toHaveProperty('http');
    const u = resolveLimits({ profile: 'unbounded' });
    expect(u.requests.perKey).toBeNull();
    expect(u.requests.login.account).toBe(5);
    expect(u.requests.itLogin.ip).toBe(5);
    for (const change of [{ ...itCredentials, loginPath: '/it' }, { ...itCredentials, totpSecret: 'bad' }, { ...itCredentials, loginSecret: 'bad' }])
        expect(() => validateItCredentials(change)).toThrow();
});
test('sign-in return navigation accepts only safe local paths', async () => {
    const { localPath } = await import('../../client/src/api/client.ts');
    for (const value of ['//evil.com', '/\\evil.com', 'javascript:alert(1)', '/%2fevil.com', '/%5cevil.com', '/%252fevil.com', '/safe%0aevil', '/%E2%80%A8evil', '/%zz', '/a b', '/bad\npath']) {
        expect(localPath(value)).toBe(false);
    }
    for (const value of ['/', '/news?from=home#post', '/articles/2026-10'])
        expect(localPath(value)).toBe(true);
});
