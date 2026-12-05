// Private disk adapter. Capability handlers are mounted by the future hosting adapter.
import { mkdir, realpath, lstat, open, unlink, copyFile, stat } from 'node:fs/promises';
import { resolve, join, dirname, relative, isAbsolute } from 'node:path';
import { constants } from 'node:fs';
import { signCapability, verifyCapability } from '../../core/lib/capabilities.ts';
import { StorageError } from '../../core/errors/index.ts';
import type { StorageAdapter } from './storage.interface.ts';
interface Capability {
    key: string;
    operation: 'upload' | 'download';
    expires: number;
}
export function createLocalStorage({ root, secret, origin = 'http://localhost', maximumBytes, now = () => new Date() }: {
    root: string;
    secret: string;
    origin?: string;
    maximumBytes: number;
    now?: () => Date;
}): StorageAdapter & {
    handle(request: Request): Promise<Response>;
} {
    if (!isAbsolute(root))
        throw new StorageError('Absolute private storage root required');
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1)
        throw new StorageError('A finite storage ceiling is required');
    const configuredBase = resolve(root), baseOrigin = new URL(origin).origin;
    const ready = (async (): Promise<string> => {
        await mkdir(configuredBase, { recursive: true });
        // Canonicalize filesystem casing without accepting a symlink in the configured root's ancestry.
        for (let ancestor = configuredBase; ; ancestor = dirname(ancestor)) {
            if ((await lstat(ancestor)).isSymbolicLink())
                throw new StorageError('Storage root must not be a symlink');
            if (dirname(ancestor) === ancestor) break;
        }
        return realpath(configuredBase);
    })();
    async function path(key: string, generated = false) {
        const base = await ready;
        if (!(generated ? /^(?:staging|files)\/[a-f0-9-]{36}$/ : /^[A-Za-z0-9][A-Za-z0-9._/-]*$/).test(key) || key.split('/').some(part => !part || part === '.' || part === '..'))
            throw new StorageError('Unsafe storage key');
        const target = join(base, key), rel = relative(base, target);
        if (rel.startsWith('..') || isAbsolute(rel))
            throw new StorageError('Storage path escapes root');
        let ancestor = base;
        for (const segment of key.split('/').slice(0, -1)) {
            ancestor = join(ancestor, segment);
            try {
                if ((await lstat(ancestor)).isSymbolicLink())
                    throw new StorageError('Storage symlink refused');
            }
            catch (error) {
                if ((error as {
                    code?: string;
                }).code !== 'ENOENT')
                    throw error;
            }
        }
        if (generated)
            await mkdir(dirname(target), { recursive: true });
        for (const part of [dirname(target), target]) {
            try {
                const canonical = await realpath(part), rel = relative(base, canonical);
                if ((await lstat(part)).isSymbolicLink() || rel.startsWith('..') || isAbsolute(rel))
                    throw new StorageError('Storage symlink refused');
            }
            catch (error) {
                if ((error as {
                    code?: string;
                }).code !== 'ENOENT')
                    throw error;
            }
        }
        return target;
    }
    const signed = async (key: string, operation: Capability['operation'], expiresAt: Date) => {
        await path(key, operation === 'upload');
        const token = await signCapability(secret, 'dovetail:disk:v1', { key, operation, expires: expiresAt.getTime() });
        return baseOrigin + '/dovetail-storage?cap=' + encodeURIComponent(token);
    };
    const adapter: StorageAdapter & {
        handle(request: Request): Promise<Response>;
    } = {
        name: 'local', maximumUploadBytes: async () => maximumBytes,
        signUpload: async (key, expiresAt) => ({ url: await signed(key, 'upload', expiresAt), expiresAt: expiresAt.toISOString(), headers: {}, method: 'PUT' }),
        async inspect(key) {
            try {
                const info = await stat(await path(key));
                if (!info.isFile())
                    throw new StorageError('Storage object is not a file');
                return { bytes: info.size, mime: null };
            }
            catch (error) {
                if ((error as {
                    code?: string;
                }).code === 'ENOENT')
                    return null;
                throw error;
            }
        },
        async read(key, limit) {
            const file = await open(await path(key), constants.O_RDONLY | constants.O_NOFOLLOW);
            try {
                const metadata = await file.stat();
                if (metadata.size > limit)
                    throw new StorageError('Storage read exceeds limit');
                const bytes = await file.readFile();
                if (bytes.length > limit)
                    throw new StorageError('Storage read exceeds limit');
                return new Uint8Array(bytes);
            }
            finally {
                await file.close();
            }
        },
        async copy(source, target) { await copyFile(await path(source), await path(target, true), constants.COPYFILE_EXCL); },
        signDownload: (key, expiresAt) => signed(key, 'download', expiresAt),
        async delete(key) {
            try {
                await unlink(await path(key));
            }
            catch (error) {
                if ((error as {
                    code?: string;
                }).code !== 'ENOENT')
                    throw error;
            }
        },
        async handle(request) {
            try {
                const url = new URL(request.url);
                if (url.origin !== baseOrigin)
                    throw new StorageError('Invalid capability origin');
                const cap = await verifyCapability<Capability>(secret, 'dovetail:disk:v1', url.searchParams.get('cap') ?? '');
                if (!Number.isFinite(cap.expires) || cap.expires <= now().getTime())
                    throw new StorageError('Expired capability');
                if (cap.operation === 'upload' && request.method === 'PUT') {
                    const target = await path(cap.key, true), file = await open(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
                    let completed = false;
                    try {
                        let bytes = 0;
                        const reader = request.body?.getReader();
                        if (!reader)
                            throw new StorageError('Missing upload body');
                        try {
                            for (;;) {
                                const chunk = await reader.read();
                                if (chunk.done)
                                    break;
                                bytes += chunk.value.byteLength;
                                if (bytes > maximumBytes)
                                    throw new StorageError('Upload exceeds storage ceiling');
                                await file.writeFile(chunk.value);
                            }
                        }
                        finally {
                            await reader.cancel();
                        }
                        completed = true;
                    }
                    finally {
                        await file.close();
                        if (!completed)
                            await unlink(target);
                    }
                    return new Response(null, { status: 201, headers: { 'cache-control': 'no-store' } });
                }
                if (cap.operation === 'download' && request.method === 'GET')
                    return new Response(new Uint8Array(await adapter.read(cap.key, maximumBytes)), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'private, no-store', 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff' } });
                throw new StorageError('Capability method refused');
            }
            catch {
                return new Response('Storage capability rejected', { status: 403, headers: { 'cache-control': 'no-store' } });
            }
        },
    };
    return adapter;
}
