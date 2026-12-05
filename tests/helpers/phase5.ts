// Phase 5 fixtures are disposable and contain only explicit throwaway credentials.
import { randomBytes } from 'node:crypto';
import type { Database } from '../../core/lib/db.ts';
import type { Application } from '../../server/app.ts';
import type { AppOptions } from '../../server/runtime.ts';
import defaults from '../../dovetail.config.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { hashPassword } from '../../core/auth/password.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { createApp } from '../../server/app.ts';
import { memoryStorage, IT, ADMIN, MEMBER, OTHER, VIEW, secret } from './phase4.ts';
import { TOTP, Secret } from '../../core/lib/totp.ts';
export { IT, ADMIN, MEMBER, OTHER, VIEW, secret };
export const password = 'Phase5 test password!';
export const itCredentials = { loginSecret: secret, totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', loginPath: '/it-test-fixture-7ff03d4b9f5a' };
export function createReplacementItCredentials() {
    return {
        ...itCredentials,
        generation: '2',
        loginSecret: randomBytes(32).toString('base64url'),
        totpSecret: new Secret({ size: 20 }).base32,
    };
}
export function phase5Config() { const config = structuredClone(defaults); config.session.cookie = { ...config.session.cookie, name: 'dovetail_session', secure: false }; config.session.development.insecureLocalhost = true; config.limits.overrides = { requests: { perKey: null }, logging: { guest_visit: { sampling: 1 } } }; return config; }
export async function phase5Fixture(owner: Database) {
    await applyMigrations(owner);
    const config = phase5Config(), hash = await hashPassword(password, config.roles.password);
    await owner.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ($1,'IT',$2,'IT')", [IT, hash]);
    for (const [uid, username, role] of [[ADMIN, 'admin', 'admin'], [MEMBER, 'member', 'member'], [OTHER, 'other', 'member'], [VIEW, 'viewer', 'view-only']])
        await owner.execute('INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ($1,$2,$3,$4,$5)', [uid, username, hash, role, IT]);
    const registry = createModuleRegistry([{ id: 'landing', name: 'Landing', route: '/', dataTypes: ['string'], maximumBytes: 1024, publicRead: true }, { id: 'news', name: 'News', route: '/news', dataTypes: ['integer', 'string', 'image', 'pdf', 'office-file'], maximumBytes: 1024, publicRead: true }, { id: 'admin-panel', name: 'Administration', route: '/admin', dataTypes: ['string'], maximumBytes: 1024, session: { authenticated: true } }]);
    await registry.synchronize(owner);
    const memory = memoryStorage(1024);
    return { config, registry, storage: memory.storage, objects: memory.objects, it: itCredentials, sessionSecret: secret, origin: 'http://localhost', mode: 'development' as const };
}
export function httpClient(app: Application, origin = 'http://localhost', ip = '127.0.0.1', baseHeaders: Readonly<Record<string, string>> = {}) {
    const cookies = new Map<string, string>();
    let csrf: string | null = null;
    async function request(path: string, method = 'GET', value?: unknown, extra: Record<string, string> = {}) {
        const headers = new Headers({ ...baseHeaders, ...extra });
        headers.set('cookie', [...cookies].map(([k, v]) => k + '=' + v).join('; '));
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
            headers.set('origin', origin);
            if (csrf && !headers.has('x-csrf-token'))
                headers.set('x-csrf-token', csrf);
        }
        if (value !== undefined)
            headers.set('content-type', 'application/json');
        const response = await app.fetch(new Request(new URL(path, origin), { method, headers, body: value === undefined ? undefined : JSON.stringify(value) }), { clientIp: ip });
        for (const cookie of response.headers.getSetCookie()) {
            const [pair] = cookie.split(';'), at = pair.indexOf('=');
            const key = pair.slice(0, at), value = pair.slice(at + 1);
            if (value)
                cookies.set(key, value);
            else
                cookies.delete(key);
        }
        return response;
    }
    return { cookies, request, setCsrf: (v: string | null) => { csrf = v; }, async login(username = 'member', pass = password, path = '/api/auth/login', additional: Record<string, string> = {}) {
            const proof = await request('/api/auth/csrf');
            const { data } = await proof.json();
            csrf = data.csrfToken;
            const response = await request(path, 'POST', { username, password: pass, ...additional });
            const payload = await response.json();
            if (response.ok)
                csrf = payload.data.csrfToken;
            return { response, payload };
        } };
}
export async function totp(owner: Database) {
    const [{ now }] = await owner.execute<{
        now: Date | string;
    }>('SELECT clock_timestamp() AS now');
    return new TOTP({ secret: Secret.fromBase32(itCredentials.totpSecret), algorithm: 'SHA1', digits: 6, period: 30 }).generate({ timestamp: new Date(now).getTime() });
}
export function application(database: Database, fixture: Omit<AppOptions, 'database'>) { return createApp({ database, ...fixture }); }
