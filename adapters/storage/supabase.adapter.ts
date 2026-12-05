// Secret keys bypass provider RLS; migrations and startup audits deny service_role application object grants.
import type { StorageAdapter, StorageMetadata } from './storage.interface.ts';
import { StorageError } from '../../core/errors/index.ts';
export interface SupabaseStorageOptions {
    url: string;
    secretKey: string;
    bucket: string;
    fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    timeoutMs?: number;
    now?: () => Date;
}
export function createSupabaseStorage({ url, secretKey, bucket, fetch: request = fetch, timeoutMs = 30000, now = () => new Date() }: SupabaseStorageOptions): StorageAdapter {
    const base = new URL(url);
    if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash || !secretKey.startsWith('sb_secret_') || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(bucket))
        throw new StorageError('Invalid private Supabase Storage configuration');
    const path = (key: string, generated = false) => {
        if (!(generated ? /^(?:staging|files)\/[a-f0-9-]{36}$/ : /^[A-Za-z0-9][A-Za-z0-9._/-]*$/).test(key) || key.split('/').some(part => !part || part === '.' || part === '..'))
            throw new StorageError('Unsafe storage key');
        return bucket + '/' + key;
    };
    async function api(endpoint: string, init: RequestInit = {}, notFound = false): Promise<Response> {
        try {
            const response = await request(new URL('/storage/v1/' + endpoint, base), { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { apikey: secretKey, ...init.headers } });
            if (!response.ok && !(notFound && [400, 404].includes(response.status)))
                throw new StorageError('Supabase Storage request failed (status ' + response.status + ')');
            return response;
        }
        catch (error) {
            if (error instanceof StorageError)
                throw error;
            throw new StorageError('Supabase Storage request failed');
        }
    }
    function signedUrl(value: string): string {
        const result = new URL(value.startsWith('/object/') ? '/storage/v1' + value : value, base);
        if (result.origin !== base.origin)
            throw new StorageError('Unexpected Storage URL origin');
        return result.href;
    }
    return {
        name: 'supabase',
        async maximumUploadBytes() {
            const response = await api('bucket/' + bucket), metadata = await response.json() as {
                public?: boolean;
                file_size_limit?: number | string | null;
            };
            const ceiling = Number(metadata.file_size_limit);
            if (metadata.public !== false || !Number.isSafeInteger(ceiling) || ceiling < 1)
                throw new StorageError('Private bucket with an enforced finite file_size_limit is required');
            return ceiling;
        },
        async signUpload(key, expiresAt) {
            const lifetime = expiresAt.getTime() - now().getTime();
            if (lifetime < 7200000 || lifetime > 7260000)
                throw new StorageError('Supabase upload lifetime must cover two hours');
            const response = await api('object/upload/sign/' + path(key, true), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ upsert: false }) });
            const data = await response.json() as {
                url?: string;
            };
            if (!data.url)
                throw new StorageError('Missing signed upload URL');
            // This token comes from the authenticated HTTPS provider response, never from client input.
            const uploadUrl = signedUrl(data.url);
            let expiry: number;
            try {
                const token = new URL(uploadUrl).searchParams.get('token')!, payload = token.split('.')[1];
                expiry = Number(JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))).exp) * 1000;
            }
            catch {
                throw new StorageError('Missing provider upload-token expiry');
            }
            if (!Number.isSafeInteger(expiry) || expiry <= 0)
                throw new StorageError('Invalid provider upload-token expiry');
            return { url: uploadUrl, expiresAt: new Date(expiry).toISOString(), headers: { 'cache-control': '0' }, method: 'PUT' };
        },
        async inspect(key) {
            const response = await api('object/info/' + path(key), {}, true);
            if (response.status === 404)
                return null;
            const info = await response.json() as {
                size?: number;
                contentType?: string;
                content_type?: string;
                cache_control?: string;
                statusCode?: string | number;
                code?: string;
                metadata?: {
                    size?: number;
                    mimetype?: string;
                };
            };
            if (!response.ok) {
                if (Number(info.statusCode) === 404 || info.code === 'NoSuchKey')
                    return null;
                throw new StorageError('Storage metadata request failed');
            }
            const bytes = Number(info.size ?? info.metadata?.size);
            if (!Number.isSafeInteger(bytes) || bytes < 0)
                throw new StorageError('Invalid Storage metadata');
            return { bytes, mime: info.content_type ?? info.contentType ?? info.metadata?.mimetype ?? null, cacheControl: info.cache_control ?? null } satisfies StorageMetadata;
        },
        async read(key, limit) {
            const response = await api('object/' + path(key)), reader = response.body?.getReader();
            if (!reader)
                throw new StorageError('Missing Storage response body');
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
                for (;;) {
                    const part = await reader.read();
                    if (part.done)
                        break;
                    size += part.value.byteLength;
                    if (size > limit)
                        throw new StorageError('Storage read exceeds limit');
                    chunks.push(part.value);
                }
            }
            finally {
                await reader.cancel();
            }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.length;
            }
            return bytes;
        },
        async copy(source, target, mime = 'application/octet-stream') { path(source); path(target, true); await api('object/copy', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bucketId: bucket, sourceKey: source, destinationKey: target, metadata: { cacheControl: 'private, max-age=0, no-store', mimetype: mime }, copyMetadata: false }) }); },
        async signDownload(key, expiresAt) {
            const seconds = Math.ceil((expiresAt.getTime() - now().getTime()) / 1000);
            if (seconds < 1 || seconds > 60)
                throw new StorageError('Download lifetime must be 1-60 seconds');
            const response = await api('object/sign/' + path(key), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expiresIn: seconds }) });
            const data = await response.json() as {
                signedURL?: string;
            };
            if (!data.signedURL)
                throw new StorageError('Missing signed download URL');
            return signedUrl(data.signedURL);
        },
        async delete(key) { path(key); await api('object/' + bucket, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: [key] }) }); },
    };
}
