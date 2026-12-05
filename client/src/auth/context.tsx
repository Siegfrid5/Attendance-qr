// Presentation state only; server services reload current authority.
import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { SessionActor } from '../../../core/session/session-manager.ts';
import { api, changeSession, setCredentials } from '../api/client.ts';
export interface ManagementTarget {
    readonly installationId: string;
    readonly audience: string;
    readonly gatewayProfile: 'direct' | 'cloudflare' | null;
    readonly contractVersion: string;
}
interface SessionView {
    readonly actor: SessionActor | null;
    readonly csrfToken: string | null;
    readonly token?: string;
    readonly management: ManagementTarget | null;
}
interface Auth {
    actor: SessionActor | null;
    management: ManagementTarget | null;
    ready: boolean;
    generation: number;
    login(input: {
        username: string;
        password: string;
        secret?: string;
        totp?: string;
    }, path?: string): Promise<void>;
    logout(all?: boolean): Promise<void>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function parseSessionView(value: unknown): SessionView {
    if (!record(value) || !(value.csrfToken === null || typeof value.csrfToken === 'string') ||
        !(value.token === undefined || typeof value.token === 'string')) throw new Error('Invalid session response');
    let actor: SessionActor | null = null;
    if (value.actor !== null) {
        const candidate = value.actor;
        if (!record(candidate) || typeof candidate.uid !== 'string' || !candidate.uid ||
            !(candidate.username === undefined || typeof candidate.username === 'string') ||
            !(candidate.subset === null || typeof candidate.subset === 'string') ||
            !(candidate.role === 'IT' || candidate.role === 'admin' || candidate.role === 'member' || candidate.role === 'view-only') ||
            !(candidate.status === 'active' || candidate.status === 'suspended' || candidate.status === 'deleted')) throw new Error('Invalid session response');
        actor = { uid: candidate.uid, username: candidate.username, role: candidate.role, subset: candidate.subset, status: candidate.status };
    }
    let management: ManagementTarget | null = null;
    if (actor?.role === 'IT') {
        if (typeof value.installationId !== 'string' || !UUID.test(value.installationId) || typeof value.audience !== 'string' ||
            typeof value.contractVersion !== 'string' || !value.contractVersion ||
            !(value.gatewayProfile === null || value.gatewayProfile === 'direct' || value.gatewayProfile === 'cloudflare') ||
            (value.gatewayProfile === null ? value.audience !== 'local' : !UUID.test(value.audience))) throw new Error('Invalid management target');
        management = { installationId: value.installationId, audience: value.audience, gatewayProfile: value.gatewayProfile, contractVersion: value.contractVersion };
    }
    return { actor, csrfToken: value.csrfToken, token: value.token, management };
}
const Context = createContext<Auth | null>(null);
export function AuthProvider({ children }: {
    children: ReactNode;
}): ReactNode {
    const [session, setSession] = useState<SessionView | null>(null), [ready, setReady] = useState(false), [generation, setGeneration] = useState(0);
    function replaceSession(next: SessionView | null): void {
        setCredentials(next?.token ?? null, next?.csrfToken ?? null);
        setSession(next);
        setGeneration(value => value + 1);
    }
    useEffect(() => {
        let live = true;
        function expired(): void { replaceSession(null); }
        window.addEventListener('dovetail:session-expired', expired);
        api<unknown>('/api/auth/session').then(parseSessionView).then(s => {
            if (live) {
                replaceSession(s);
            }
        }).catch(() => {
            if (live) {
                expired();
                console.error('[Auth] Session initialization failed');
            }
        }).finally(() => {
            if (live)
                setReady(true);
        });
        return () => { live = false; window.removeEventListener('dovetail:session-expired', expired); };
    }, []);
    const value: Auth = { actor: session?.actor ?? null, management: session?.management ?? null, ready, generation, async login(input, path = '/api/auth/login'): Promise<void> {
            await changeSession(async request => {
                const proof = await request<unknown>('/api/auth/csrf');
                if (!record(proof) || typeof proof.csrfToken !== 'string' || !proof.csrfToken) throw new Error('Invalid sign-in challenge');
                replaceSession(parseSessionView(await request<unknown>(path, 'POST', input, proof.csrfToken)));
            });
        }, async logout(all = false): Promise<void> {
            await changeSession(async request => {
                await request('/api/auth/logout' + (all ? '-all' : ''), 'POST', {});
                replaceSession(null);
            });
        } };
    return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useAuth(): Auth {
    const context = useContext(Context);
    if (!context)
        throw Error('AuthProvider required');
    return context;
}
