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
import { disabledStorage } from '../../adapters/storage/disabled.adapter.ts';
import { phase5Config, secret } from './phase5.ts';

export interface FeedingAdminFixture { username: string; password: string }

export function createFeedingAdminFixture(): FeedingAdminFixture {
    return { username: 'feeding-admin-' + crypto.randomUUID().slice(0, 8), password: crypto.randomUUID() };
}

export function createFeedingTestKeys(): { FEEDING_SIGNING_KEY: string; FEEDING_QUEUE_KEY: string } {
    const format = { format: 'pem', type: 'pkcs8' } as const;
    return {
        FEEDING_SIGNING_KEY: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export(format).toString(),
        FEEDING_QUEUE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export(format).toString(),
    };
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
    const keyEnv = createFeedingTestKeys();
    const keys = await createFeedingKeys(keyEnv.FEEDING_SIGNING_KEY, keyEnv.FEEDING_QUEUE_KEY);
    return { config, registry, feeding: keys, sessionSecret: secret, mode: 'development' as const,
        storage: disabledStorage, moduleRoutes: [feedingRoutes], adminUid: first.uid };
}
