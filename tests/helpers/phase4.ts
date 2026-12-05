// Shared Phase 4 fixtures contain no hosted credentials and use isolated schemas only.
import type { Database } from '../../core/lib/db.ts';
import type { StorageAdapter } from '../../adapters/storage/storage.interface.ts';
import defaults from '../../dovetail.config.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { createPostService } from '../../core/posts/post.service.ts';
export const IT = '001-2026-09-0001', ADMIN = '002-2026-09-0002', MEMBER = '003-2026-09-0003', OTHER = '003-2026-09-0004', VIEW = '004-2026-09-0000-0005';
export const secret = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), c => c.charCodeAt(0));
export function phase4Config() { const config = structuredClone(defaults); config.permissions.grants = { admin: { news: ['view', 'create', 'update', 'delete'] }, member: { news: ['view', 'create', 'update', 'delete'] }, 'view-only': { news: ['view'] } }; config.limits.overrides = { storage: { maximumFileBytes: 1024, quotaBytes: 4096 } }; return config; }
export const registry = () => createModuleRegistry([{ id: 'news', name: 'News', route: '/news', dataTypes: ['integer', 'string', 'image', 'pdf', 'office-file'], maximumBytes: 1024, publicRead: true }]);
export async function phase4Fixture(database: Database) {
    await applyMigrations(database);
    await database.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ($1,'IT','$argon2id$fixture','IT')", [IT]);
    for (const [uid, role] of [[ADMIN, 'admin'], [MEMBER, 'member'], [OTHER, 'member'], [VIEW, 'view-only']])
        await database.execute('INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ($1,$1,$2,$3,$4)', [uid, '$argon2id$fixture', role, IT]);
    const modules = registry();
    await modules.synchronize(database);
    return { config: phase4Config(), registry: modules };
}
export const text = (data = 'hello', visibility: 'module' | 'owner' | 'members' = 'module') => ({ dataType: 'string' as const, data, visibility });
export const actor = (actorUid: string | null) => ({ actorUid });
export function memoryStorage(ceiling = 1024) {
    const objects = new Map<string, Uint8Array>();
    const storage: StorageAdapter = { name: 'memory', maximumUploadBytes: async () => ceiling, signUpload: async (key, expiresAt) => ({ url: 'https://example.test/' + key, expiresAt: expiresAt.toISOString(), headers: {}, method: 'PUT' }), inspect: async (key) => objects.has(key) ? { bytes: objects.get(key)!.length, mime: null } : null, read: async (key, max) => {
            const data = objects.get(key);
            if (!data || data.length > max)
                throw new Error('Injected bounded read failure');
            return new Uint8Array(data);
        }, copy: async (source, target) => {
            if (objects.has(target))
                throw new Error('Immutable copy conflict');
            const data = objects.get(source);
            if (!data)
                throw new Error('Missing source');
            objects.set(target, new Uint8Array(data));
        }, signDownload: async (key) => 'https://example.test/' + key, delete: async (key) => { objects.delete(key); } };
    return { objects, storage };
}
export function services(database: Database, fixture: Awaited<ReturnType<typeof phase4Fixture>>, storage?: StorageAdapter) { return createPostService({ database, ...fixture, storage }); }
