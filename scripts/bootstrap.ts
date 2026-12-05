// Initial IT creation is owner-only and preview-first. No route imports this command.
import type { Database } from '../core/lib/db.ts';
import type { DovetailConfig } from '../core/lib/validate.ts';
import { createUidGenerator } from '../core/uid/generator.ts';
import { createLogger } from '../core/logging/logger.ts';
import { hashPassword, validatePassword } from '../core/auth/password.ts';
import{credentialBinding,credentialGeneration}from'../core/auth/it-credentials.ts';
import{assertOwnerReady}from'./owner-context.ts';
import { validateItCredentials } from '../core/auth/login.ts';
import { ACCOUNT_LOCK } from '../core/session/session-manager.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import defaults from '../dovetail.config.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export interface BootstrapOptions {
    apply?: boolean;
    username: string;
    password: string;
    loginSecret: string;
    totpSecret: string;
    loginPath: string;
    generation?:string;
}
export async function bootstrapIt(database: Database, config: DovetailConfig, options: BootstrapOptions) {
    validateItCredentials(options);
    if (!options.username.trim() || options.username.length > 256)
        throw new ConfigurationError('Valid bootstrap username required');
    validatePassword(options.password, config.roles.password);
    await database.transaction(assertOwnerReady);
    const [{ count }] = await database.execute<{
        count: number;
    }>('SELECT count(*)::integer AS count FROM accounts');
    if (count)
        throw new ConfigurationError('Bootstrap requires an empty account table; existing IT is never overwritten');
    if (!options.apply)
        return { apply: false, willCreate: 'IT' };
    const hash = await hashPassword(options.password, config.roles.password),binding=await credentialBinding(options),generation=credentialGeneration(options.generation);
    return createLogger({ database, config }).transaction(async (tx) => {
        await tx.execute(ACCOUNT_LOCK);await assertOwnerReady(tx);
        if ((await tx.execute('SELECT uid FROM accounts')).length)
            throw new ConfigurationError('Bootstrap requires an empty account table; existing IT is never overwritten');
        const uid = await createUidGenerator({ counter: tx, config: config.uid }).account('IT');
        await tx.execute("INSERT INTO accounts(uid,username,password_hash,role,it_credential_generation,it_credential_binding) VALUES ($1,$2,$3,'IT',$4,$5)", [uid, options.username.trim(), hash,generation,binding]);
        await tx.audit({ kind: 'maintenance', actorRole: 'IT', actorUid: uid, targetUid: uid, action: 'it_bootstrapped', module: 'accounts', outcome: 'success' });
        return { apply: true, uid };
    });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    let db: ReturnType<typeof createPostgresAdapter> | undefined;
    try {
        if (process.argv.slice(2).some(a => a !== '--apply'))
            throw new ConfigurationError('Usage: bun run bootstrap [--apply]');
        if (!process.env.DATABASE_URL_DIRECT)
            throw new ConfigurationError('DATABASE_URL_DIRECT is required for host bootstrap');
        db = createPostgresAdapter({ url: process.env.DATABASE_URL_DIRECT,schema:process.env.DOVETAIL_DATABASE_SCHEMA??'public' });
        console.log(JSON.stringify(await bootstrapIt(db, defaults, { apply: process.argv.includes('--apply'), username: process.env.IT_BOOTSTRAP_USERNAME ?? '', password: process.env.IT_BOOTSTRAP_PASSWORD ?? '', loginSecret: process.env.IT_LOGIN_SECRET ?? '', totpSecret: process.env.IT_TOTP_SECRET ?? '', loginPath: process.env.IT_LOGIN_PATH ?? '',generation:process.env.IT_CREDENTIAL_GENERATION })));
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Bootstrap failed; credentials withheld.');
        process.exitCode = 1;
    }
    finally {
        await db?.close();
    }
}
