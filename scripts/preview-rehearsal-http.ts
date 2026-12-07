// Protected deployment clients. Provider secrets/cookies are never persisted by this module.
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Database } from '../core/lib/db.ts';
import type { PreviewAccount } from './preview-acceptance.ts';
import type { PrivatePreview, RehearsalReceipt } from './preview-rehearsal-state.ts';
import { requireCondition, privateCredentials } from './preview-rehearsal-state.ts';
import { TOTP, Secret } from '../core/lib/totp.ts';
import vercelConfig from '../vercel.json' with { type: 'json' };
export type HostingTarget = 'bun' | 'node';
interface Project {
    id: string;
    name: string;
    ssoProtection?: {
        deploymentType: string;
    };
    protectionBypass?: Record<string, {
        scope: string;
    }>;
}
interface Deployment {
    id: string;
    url: string;
    projectId: string;
    readyState: string;
    target: string;
    regions: string[];
    nodeVersion?: string;
}
export class VercelInspection {
    readonly scope: string;
    readonly cli: string;
    constructor(scope: string, cli = resolve('.local/vercel-cli/node_modules/vercel/dist/index.js')) { this.scope = scope; this.cli = cli; }
    invoke(args: string[]) {
        try {
            return execFileSync('node', [this.cli, ...args, '--scope', this.scope], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000, env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
        }
        catch {
            throw new Error('Vercel inspection failed; provider output withheld');
        }
    }
    api<T>(endpoint: string): T { return JSON.parse(this.invoke(['api', endpoint])) as T; }
    project(name: string) {
        requireCondition(/^[a-z0-9][a-z0-9-]{0,99}$/.test(name), 'Invalid disposable project name');
        const p = this.api<Project>('/v9/projects/' + name);
        requireCondition(p.name === name && p.ssoProtection?.deploymentType === 'all', 'Project identity/protection differs');
        return p;
    }
    deployment(value: string, projectId: string) {
        requireCondition(/^(?:dpl_[A-Za-z0-9]+|[a-z0-9-]+\.vercel\.app)$/.test(value), 'Expected a deployment ID or verified Vercel hostname');
        const d = this.api<Deployment>('/v13/deployments/' + value);
        requireCondition(d.projectId === projectId && d.readyState === 'READY' && d.target === 'production' && d.regions?.includes(vercelConfig.regions[0]) && /^[a-z0-9-]+\.vercel\.app$/.test(d.url), 'Deployment project/state/region differs');
        return d;
    }
    inspect(target: HostingTarget, project: RehearsalReceipt['projects'][HostingTarget], id?: string) {
        const p = this.project(project.name);
        requireCondition(p.id === project.id, 'Registered Vercel project ID differs');
        const alias = this.deployment(new URL(project.origin).hostname, p.id), d = id ? this.deployment(id, p.id) : alias;
        requireCondition(!id || alias.id === d.id, 'Canonical alias has not activated the supplied deployment');
        return { project: p, deployment: d };
    }
    assertActivePair(projects:RehearsalReceipt['projects'],ids:Record<HostingTarget,string>) {for(const target of ['bun','node'] as const)this.inspect(target,projects[target],ids[target]);}
    selectedRuntime(target: HostingTarget, id: string) {
        // Capture both streams; neither the provider output nor its environment can enter reports.
        const r = spawnSync('node', [this.cli, 'inspect', id, '--logs', '--scope', this.scope], { encoding: 'utf8', timeout: 90000, env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
        const text = (r.stdout ?? '') + '\n' + (r.stderr ?? '');
        requireCondition(r.status === 0 && (target === 'bun' ? /using ["“]bun["”]/i.test(text) : /defaulting to ["“]node["”]/i.test(text)), 'Remote build did not confirm the intended runtime');
    }
    client(project: RehearsalReceipt['projects'][HostingTarget], transport?: string) {
        const p = this.project(project.name);
        requireCondition(p.id === project.id, 'Registered Vercel project differs');
        const bypass = Object.entries(p.protectionBypass ?? {}).find(([, entry]) => entry.scope === 'automation-bypass')?.[0];
        requireCondition(bypass, 'Authorized deployment-protection bypass is unavailable');
        const origin = project.origin, target = transport ?? origin;
        requireCondition(new URL(origin).protocol === 'https:' && new URL(origin).hostname === p.name + '.vercel.app', 'Unexpected canonical project origin');
        if (transport) {
            const d = this.deployment(new URL(target).hostname, p.id);
            requireCondition(target === 'https://' + d.url, 'Immutable deployment URL differs');
        }
        return new RehearsalHttpClient(origin, target, bypass);
    }
}
export class RehearsalHttpClient {
    readonly cookies = new Map<string, string>();
    #csrf: string | null = null;
    readonly origin: string;
    readonly transport: string;
    #bypass: string;
    constructor(origin: string, transport: string, bypass: string) { for (const value of [origin, transport]) {
        const url = new URL(value);
        requireCondition(url.protocol === 'https:' && url.hostname.endsWith('.vercel.app') && url.origin === value, 'Invalid protected transport origin');
    } this.origin = origin; this.transport = transport; this.#bypass = bypass; }
    async request(path: string, method = 'GET', value?: unknown, extra: Record<string, string> = {}) {
        requireCondition(path.startsWith('/') && !path.startsWith('//') && new URL(path, this.origin).origin === this.origin, 'Request path escapes its registered origin');
        const headers = new Headers(extra);
        headers.set('x-vercel-protection-bypass', this.#bypass);
        headers.set('cookie', [...this.cookies].map(([k, v]) => k + '=' + v).join('; '));
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
            headers.set('origin', this.origin);
            if (this.#csrf && !headers.has('x-csrf-token'))
                headers.set('x-csrf-token', this.#csrf);
        }
        if (value !== undefined)
            headers.set('content-type', 'application/json');
        const response = await fetch(new URL(path, this.transport), { method, headers, body: value === undefined ? undefined : JSON.stringify(value), redirect: 'error', signal: AbortSignal.timeout(60000) });
        for (const cookie of response.headers.getSetCookie()) {
            const pair = cookie.split(';')[0], at = pair.indexOf('='), name = pair.slice(0, at), v = pair.slice(at + 1);
            if (v)
                this.cookies.set(name, v);
            else
                this.cookies.delete(name);
        }
        return response;
    }
    async data<T = Record<string, unknown>>(path: string, method = 'GET', value?: unknown, status = 200) { const response = await this.request(path, method, value); requireCondition(response.status === status, 'Rehearsal HTTP assertion failed: expected ' + status + ', received ' + response.status); const payload = await response.json() as {
        data: T;
    }; return payload.data; }
    async login(account: PreviewAccount, material: PrivatePreview, code?: string) { const proof = await this.data<{
        csrfToken: string;
    }>('/api/auth/csrf'); this.#csrf = proof.csrfToken; const credentials = privateCredentials(material); const response = await this.request(code === undefined ? '/api/auth/login' : credentials.loginPath + '/session', 'POST', { username: account.username, password: account.password, ...(code === undefined ? {} : { secret: credentials.loginSecret, totp: code }) }); const payload = await response.json() as {
        data?: {
            actor: {
                uid: string;
            };
            csrfToken: string;
        };
    }; if (response.ok) {
        this.#csrf = payload.data!.csrfToken;
        requireCondition(payload.data?.actor.uid === account.uid, 'Login returned another account');
    } return response.status; }
    async browser() { const env = { ...process.env }; for (const name of Object.keys(env))
        if (/DATABASE|SUPABASE|IT_|SESSION_SECRET/.test(name))
            delete env[name]; let result: {
        passed?: boolean;
    }; try {
        result = JSON.parse(execFileSync('node', [resolve('scripts/preview-rehearsal-browser.ts')], { input: JSON.stringify({ origin: this.origin, bypass: this.#bypass, cookies: [...this.cookies] }), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000, env }));
    }
    catch {
        throw Error('Node-driven isolated browser failed; output withheld');
    } requireCondition(result.passed, 'Node-driven isolated browser assertion failed'); }
}
export async function rehearsalCode(database: Database, material: PrivatePreview, fresh = true) {
    let [row] = await database.execute<{
        now: string | Date;
        step: string | null;
    }>('SELECT clock_timestamp() AS now,last_totp_step::text AS step FROM accounts WHERE uid=$1', [material.accounts.find(a => a.role === 'IT')!.uid]);
    if (fresh && row.step !== null && Math.floor(new Date(row.now).getTime() / 30000) <= Number(row.step)) {
        const ms = (Number(row.step) + 1) * 30000 - new Date(row.now).getTime() + 250;
        requireCondition(ms > 0 && ms <= 30500, 'TOTP clock outside the expected next step');
        await new Promise(r => setTimeout(r, ms));
        [row] = await database.execute<{
            now: string | Date;
            step: string | null;
        }>('SELECT clock_timestamp() AS now,last_totp_step::text AS step FROM accounts WHERE uid=$1', [material.accounts.find(a => a.role === 'IT')!.uid]);
    }
    return new TOTP({ secret: Secret.fromBase32(material.environment.IT_TOTP_SECRET), algorithm: 'SHA1', digits: 6, period: 30 }).generate({ timestamp: new Date(row.now).getTime() });
}
