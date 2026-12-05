import { generateKeyPairSync } from 'node:crypto';
import type { Database } from '../../core/lib/db.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { createModuleRegistry } from '../../core/modules/registry.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { bootstrapHeadlessAdmin, changeOverwatchMode } from '../../scripts/overwatch-mode.ts';
import { feedingConfig } from '../../modules/feeding/profile.ts';
import feeding from '../../modules/feeding/module.config.ts';
import { feedingRoutes } from '../../modules/feeding/server/routes.ts';
import { createFeedingKeys } from '../../modules/feeding/server/keys.ts';
import { memoryStorage } from './phase4.ts';
import { phase5Config, secret } from './phase5.ts';

export interface FeedingAdminFixture { username: string; password: string }

export function createFeedingAdminFixture(): FeedingAdminFixture {
    return { username: 'feeding-admin-' + crypto.randomUUID().slice(0, 8), password: crypto.randomUUID() };
}

export async function feedingFixture(owner: Database, feedingAdmin: FeedingAdminFixture) {
    await applyMigrations(owner);
    const config = feedingConfig(phase5Config());
    const policy = await readOverwatchPolicy(owner);
    const intent = { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'headless' } as const;
    const mode = await changeOverwatchMode(owner, config, secret, intent);
    if (mode.apply) throw new Error('Expected a headless preview');
    await changeOverwatchMode(owner, config, secret, { ...intent, apply: true, confirmation: mode.confirmation });
    config.overwatch = { ...config.overwatch, mode: 'headless', duty: 'site' };
    const preview = await bootstrapHeadlessAdmin(owner, config, secret, feedingAdmin);
    if (preview.apply) throw new Error('Expected a bootstrap preview');
    const first = await bootstrapHeadlessAdmin(owner, config, secret, { ...feedingAdmin, apply: true, confirmation: preview.confirmation });
    if (!first.apply) throw new Error('First admin was not bootstrapped');
    const registry = createModuleRegistry([feeding]);
    await registry.synchronize(owner);
    const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    const queue = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const keys = await createFeedingKeys(signing.export({ format: 'pem', type: 'pkcs8' }).toString(), queue.export({ format: 'pem', type: 'pkcs8' }).toString());
    return { config, registry, feeding: keys, sessionSecret: secret, mode: 'development' as const,
        storage: memoryStorage(1024).storage, moduleRoutes: [feedingRoutes], adminUid: first.uid };
}
