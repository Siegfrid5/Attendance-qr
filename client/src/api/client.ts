// Browser credentials stay in memory; default session cookies are HttpOnly.
let csrf: string | null = null, bearer: string | null = null, generation = 0;
const pending = new Set<Promise<unknown>>();
let sessionChange = Promise.resolve();
export interface ApiFailure {
    code: string;
    message: string;
    reason?: string;
    expectedRevision?: string;
    actualRevision?: string;
    requestId?: string;
}
export class ApiError extends Error {
    readonly status: number;
    readonly detail: ApiFailure;
    constructor(status: number, detail: ApiFailure) { super(detail.message); this.status = status; this.detail = detail; }
}
export function setCredentials(token: string | null, csrfToken: string | null): void { bearer = token; csrf = csrfToken; generation++; }
// Drain old responses before replacing cookies, and hold new requests until credentials are installed.
export function changeSession<T>(operation: (request: typeof requestApi) => Promise<T>): Promise<T> {
    const change = sessionChange.then(async (): Promise<T> => {
        await Promise.allSettled([...pending]);
        return operation(requestApi);
    });
    sessionChange = change.then(() => {}, () => {});
    return change;
}
// Sign-in return destinations must remain local, including after decoding.
export function localPath(value: unknown): value is string {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f-\u009f\u2028\u2029]/u.test(value) || /%(?:2f|5c|25|0[0-9a-f]|1[0-9a-f]|7f)/i.test(value))
        return false;
    try {
        const decoded = decodeURIComponent(value), base = 'https://dovetail.invalid';
        return new URL(value, base).origin === base && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(decoded);
    }
    catch {
        return false;
    }
}
export async function api<T>(path: string, method = 'GET', value?: unknown, proof?: string, signal?: AbortSignal): Promise<T> {
    const requestedGeneration = generation;
    await sessionChange;
    if (requestedGeneration !== generation)
        throw new ApiError(409, { code: 'SESSION_CHANGED', message: 'Session changed; retry the request' });
    return requestApi<T>(path, method, value, proof, signal);
}
function track<T>(request: Promise<T>): Promise<T> {
    pending.add(request);
    void request.then(() => pending.delete(request), () => pending.delete(request));
    return request;
}
function requestApi<T>(path: string, method = 'GET', value?: unknown, proof?: string, signal?: AbortSignal): Promise<T> {
    return track(send<T>(path, method, value, proof, signal));
}
export async function apiPdf(path: string, value: unknown): Promise<Blob> {
    const requestedGeneration = generation;
    await sessionChange;
    if (requestedGeneration !== generation)
        throw new ApiError(409, { code: 'SESSION_CHANGED', message: 'Session changed; retry the request' });
    return track(send<Blob>(path, 'POST', value, undefined, undefined, true));
}
async function send<T>(path: string, method: string, value?: unknown, proof?: string, signal?: AbortSignal, pdf = false): Promise<T> {
    const sentGeneration = generation;
    const headers = new Headers();
    if (value !== undefined)
        headers.set('content-type', 'application/json');
    if (bearer)
        headers.set('authorization', 'Bearer ' + bearer);
    if (!['GET', 'HEAD'].includes(method) && (proof ?? csrf))
        headers.set('x-csrf-token', (proof ?? csrf)!);
    const response = await fetch(path, { method, headers, credentials: 'same-origin', signal, body: value === undefined ? undefined : JSON.stringify(value) });
    if (pdf && response.ok && response.headers.get('content-type')?.startsWith('application/pdf')) {
        const file = await response.blob();
        if (sentGeneration !== generation)
            throw new ApiError(409, { code: 'SESSION_CHANGED', message: 'Session changed; retry the request' });
        return file as T;
    }
    const payload = await response.json() as {
        data: T;
        error?: ApiFailure;
    };
    if (sentGeneration !== generation)
        throw new ApiError(409, { code: 'SESSION_CHANGED', message: 'Session changed; retry the request' });
    if (!response.ok) {
        if (response.status === 401 && payload.error?.code === 'UNAUTHENTICATED' && (bearer !== null || csrf !== null)) {
            setCredentials(null, null);
            window.dispatchEvent(new Event('dovetail:session-expired'));
        }
        throw new ApiError(response.status, payload.error ?? { code: 'REQUEST_FAILED', message: 'Request failed' });
    }
    return payload.data;
}
export function message(error: unknown): string {
    if (error instanceof ApiError && error.detail.requestId)
        return error.message + ' (reference: ' + error.detail.requestId + ')';
    return error instanceof Error ? error.message : 'Request failed';
}
