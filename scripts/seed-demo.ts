// Local/isolated demo creation only. No default passwords, account overwrite or infrastructure provisioning.
import type { Database } from '../core/lib/db.ts';
import type { DovetailConfig, Role } from '../core/lib/validate.ts';
import type { ItCredentials } from '../core/auth/login.ts';
import { validateConfig } from '../core/lib/validate.ts';
import { accountInput, validateAccountState } from '../core/accounts/account.model.ts';
import { hashPassword } from '../core/auth/password.ts';
import { validateItCredentials } from '../core/auth/login.ts';
import { credentialBinding, credentialGeneration } from '../core/auth/it-credentials.ts';
import { ACCOUNT_LOCK } from '../core/session/session-manager.ts';
import { createUidGenerator } from '../core/uid/generator.ts';
import { createLogger } from '../core/logging/logger.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { assertOwnerReady } from './owner-context.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import defaults from '../dovetail.config.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const roles = ['IT', 'admin', 'member', 'view-only'] as const;
export interface DemoCredentials {
    username: string;
    password: string;
}
export interface DemoSeedOptions {
    isolated: boolean;
    apply?: boolean;
    accounts: Record<Role, DemoCredentials>;
    it: ItCredentials;
}
export async function seedDemo(database: Database, configuration: DovetailConfig, options: DemoSeedOptions) {
    if (options.isolated !== true)
        throw new ConfigurationError('Demo seed requires explicit local/isolated confirmation');
    const config = validateConfig(configuration);
    validateItCredentials(options.it);
    const values = roles.map(role => { const value = accountInput({ ...options.accounts[role], role, status: 'active' }, config); validateAccountState(value, config); return value; });
    if (config.roles.adminSlots !== null && config.roles.adminSlots < 1)
        throw new ConfigurationError('Demo requires capacity for one admin');
    const empty = async (tx: import('../core/lib/db.ts').SqlExecutor) => {
        await assertOwnerReady(tx);
        if ((await tx.execute('SELECT uid FROM accounts LIMIT 1')).length)
            throw new ConfigurationError('Demo seed requires an empty account table; no accounts are overwritten');
        for (const table of ['posts', 'versions', 'sessions', 'storage_objects', 'logs', 'rate_windows']) {
            // Closed object list: no developer/caller text is interpolated into SQL.
            if ((await tx.execute('SELECT 1 FROM ' + table + ' LIMIT 1')).length)
                throw new ConfigurationError('Demo seed requires empty application data; existing records are never adopted');
        }
        if ((await tx.execute('SELECT 1 FROM uid_counter WHERE value<>0 LIMIT 1')).length)
            throw new ConfigurationError('Demo seed requires unused counters; counters are never reset');
        const duplicate = await tx.execute<{
            count: number;
        }>('SELECT count(DISTINCT lower(value))::integer AS count FROM unnest($1::text[]) value', [values.map(v => v.username)]);
        if (duplicate[0].count !== 4)
            throw new ConfigurationError('Demo usernames must be distinct ignoring case');
    };
    await database.transaction(empty);
    if (!options.apply)
        return { apply: false, roles: [...roles] };
    const hashes: string[] = [];
    for (const value of values)
        hashes.push(await hashPassword(value.password, config.roles.password));
    const binding = await credentialBinding(options.it), generation = credentialGeneration(options.it.generation);
    return createLogger({ database, config }).transaction(async (tx) => {
        await tx.execute(ACCOUNT_LOCK);
        await empty(tx);
        const generator = createUidGenerator({ counter: tx, config: config.uid }), created: Array<{
            uid: string;
            role: Role;
        }> = [];
        let itUid = '';
        for (const [index, value] of values.entries()) {
            const uid = await generator.account(value.role);
            if (value.role === 'IT')
                itUid = uid;
            await tx.execute('INSERT INTO accounts(uid,username,password_hash,role,created_by,it_credential_generation,it_credential_binding) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uid, value.username, hashes[index], value.role, value.role === 'IT' ? null : itUid, value.role === 'IT' ? generation : '1', value.role === 'IT' ? binding : null]);
            await tx.audit({ kind: 'maintenance', actorRole: 'IT', actorUid: itUid, targetUid: uid, module: 'accounts', action: 'demo_account_created', outcome: 'success' });
            created.push({ uid, role: value.role });
        }
        return { apply: true, accounts: created };
    });
}
export function assertLocalDemoEnvironment(env: Record<string, string | undefined>) {
    if (env.NODE_ENV === 'production' || !env.DATABASE_URL_DIRECT || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.DATABASE_URL_DIRECT).hostname))
        throw new ConfigurationError('Demo CLI requires a loopback direct database URL and non-production mode');
}
export async function seedDemoFromEnvironment(env: Record<string, string | undefined> = process.env, args = process.argv.slice(2)) {
    assertLocalDemoEnvironment(env);
    if (!args.includes('--isolated') || args.some(a => !['--apply', '--isolated'].includes(a)))
        throw new ConfigurationError('Usage: bun run seed:demo --isolated [--apply]');
    const accounts = Object.fromEntries(roles.map(role => { const prefix = 'DEMO_' + (role === 'view-only' ? 'VIEW' : role.toUpperCase()); return [role, { username: env[prefix + '_USERNAME'] ?? '', password: env[prefix + '_PASSWORD'] ?? '' }]; })) as Record<Role, DemoCredentials>;
    const db = createPostgresAdapter({ url: env.DATABASE_URL_DIRECT!, schema: env.DOVETAIL_DATABASE_SCHEMA ?? 'public' });
    try {
        return await seedDemo(db, defaults, { isolated: true, apply: args.includes('--apply'), accounts, it: { loginSecret: env.IT_LOGIN_SECRET ?? '', totpSecret: env.IT_TOTP_SECRET ?? '', loginPath: env.IT_LOGIN_PATH ?? '', generation: env.IT_CREDENTIAL_GENERATION } });
    }
    finally {
        await db.close();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await seedDemoFromEnvironment()));
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Demo setup failed; private values withheld.');
        process.exitCode = 1;
    }
}
