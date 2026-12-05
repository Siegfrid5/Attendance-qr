import { ApiError, changeSession, setCredentials } from '../../../client/src/api/client.ts';
import { parseSessionView } from '../../../client/src/auth/context.tsx';
import type { SessionActor } from '../../../core/session/session-manager.ts';

export type Staff = SessionActor & { role: 'admin' | 'member'; username: string };
type SessionRequest = Parameters<Parameters<typeof changeSession>[0]>[0];

function staff(value: unknown): Staff | null {
    const session = parseSessionView(value);
    const actor = session.actor;
    setCredentials(null, session.csrfToken);
    if (actor?.status === 'active' && actor.username && (actor.role === 'admin' || actor.role === 'member'))
        return { ...actor, role: actor.role, username: actor.username };
    return null;
}

async function challenge(request: SessionRequest, signal: AbortSignal): Promise<string> {
    const proof = await request<{ csrfToken: string }>('/api/auth/csrf', 'GET', undefined, undefined, signal);
    return proof.csrfToken;
}

export function onlineStaff(): Promise<Staff | null> {
    return changeSession(async request => {
        const signal = AbortSignal.timeout(7000);
        try {
            const actor = staff(await request('/api/auth/session', 'GET', undefined, undefined, signal));
            if (actor) return actor;
        } catch (error) {
            if (!(error instanceof ApiError && error.status === 401)) throw error;
        }
        try {
            const proof = await challenge(request, signal);
            return staff(await request('/api/auth/feeding/renew', 'POST', {}, proof, signal));
        } catch (error) {
            if (!(error instanceof ApiError && error.status === 401)) throw error;
            setCredentials(null, null);
            return null;
        }
    });
}

export function loginStaff(username: string, password: string): Promise<Staff> {
    return changeSession(async request => {
        const signal = AbortSignal.timeout(15000);
        const actor = staff(await request('/api/auth/login', 'POST', { username, password }, await challenge(request, signal), signal));
        if (!actor) throw new Error('A staff account is required');
        return actor;
    });
}

export function finishSignOut(): Promise<void> {
    return changeSession(async request => {
        const signal = AbortSignal.timeout(7000);
        await request('/api/auth/feeding/forget', 'POST', {}, await challenge(request, signal), signal);
        setCredentials(null, null);
    });
}

export function networkFailure(error: unknown): boolean {
    return error instanceof TypeError || error instanceof DOMException && ['AbortError','TimeoutError','NetworkError'].includes(error.name)
        || error instanceof ApiError && [502, 503, 504].includes(error.status);
}
