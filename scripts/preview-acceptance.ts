// Durable, owner-controlled fixtures for an explicitly authorized disposable preview. Imports are inert.
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import type { Database, DatabaseAdapter } from '../core/lib/db.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { ReceiptJournal, ownerIdentity, endpointIdentity, createControlledRole, assertRoleControl, quoteIdentifier, scramVerifier, reviewedRuntimeGrants, cleanupFixtures, parseReceipt } from './database-admin.ts';
import type { RecoveryReceipt } from './database-admin.ts';
import { applyMigrations, dovetailObjects } from './migrate.ts';
import { assertInventory, assertPrivateSchema, assertPrivateDefaults } from './database-privileges.ts';
import { bootstrapIt } from './bootstrap.ts';
import defaults from '../dovetail.config.ts';
import { createAccountService } from '../core/accounts/account.service.ts';
import { discoverModules } from '../core/lib/modules.ts';
import { Secret } from '../core/lib/totp.ts';
import { verifyPassword } from '../core/auth/password.ts';
import { credentialBinding } from '../core/auth/it-credentials.ts';
export type PreviewEnvironment = Record<string, string | undefined>;
export interface PreviewPlan {
    project: string;
    schema: string;
    owner: string;
    runtime: string;
    bucket: string;
    maximumBytes: number;
}
export interface PreviewAccount {
    role: 'IT' | 'admin' | 'member' | 'view-only';
    username: string;
    password: string;
    uid?: string;
}
export interface PreviewReceipt {
    version: 1;
    plan: PreviewPlan;
    database: RecoveryReceipt;
    createdAt: string;
    bucketCreatedAt: string | null;
    status: 'preparing' | 'ready' | 'complete';
    revision: string;
    fingerprint: string;
    publicBefore: string;
    dataApi: 'user-confirmed-disabled';
}
export function previewPlan(project: string, suffix = randomBytes(12).toString('hex')): PreviewPlan {
    if (!/^[a-z]{20}$/.test(project) || !/^[a-f0-9]{24}$/.test(suffix))
        throw new ConfigurationError('Invalid preview project or suffix');
    return { project, schema: 'dovetail_preview_' + suffix, owner: 'dovetail_preview_owner_' + suffix, runtime: 'dovetail_preview_run_' + suffix, bucket: 'dovetail-preview-' + suffix, maximumBytes: 10485760 };
}
export function previewConfiguration(env: PreviewEnvironment) {
    const project = env.SUPABASE_TEST_PROJECT_REF ?? '', url = env.SUPABASE_URL ?? '', key = env.SUPABASE_STORAGE_SECRET_KEY ?? '', direct = env.DATABASE_URL_DIRECT ?? '', pooled = env.DATABASE_URL ?? '';
    try {
        const storage = new URL(url), owner = new URL(direct), runtime = new URL(pooled);
        if (!/^[a-z]{20}$/.test(project) || storage.origin !== url || storage.hostname !== project + '.supabase.co' || storage.protocol !== 'https:'
            || owner.hostname !== 'db.' + project + '.supabase.co' || owner.port !== '5432' || owner.username !== 'postgres' || !owner.password || owner.searchParams.get('sslmode') !== 'require'
            || !['postgres:', 'postgresql:'].includes(owner.protocol) || !['postgres:', 'postgresql:'].includes(runtime.protocol)
            || !runtime.hostname.endsWith('.pooler.supabase.com') || runtime.port !== '6543' || !decodeURIComponent(runtime.username).endsWith('.' + project)
            || runtime.searchParams.get('sslmode') !== 'require' || runtime.pathname !== owner.pathname || !key.startsWith('sb_secret_'))
            throw Error();
    }
    catch {
        throw new ConfigurationError('Preview requires matching throwaway project, TLS direct owner and transaction-pooler templates, and a server-only Secret API key');
    }
    return { project, url, key, direct, pooled };
}
export function previewRuntimeUrl(template: string, role: string, password: string): string {
    const url = new URL(template), ref = decodeURIComponent(url.username).split('.').at(-1);
    if (!/^dovetail_[a-z0-9_]{1,54}$/.test(role) || !ref)
        throw new ConfigurationError('Invalid preview runtime identity');
    url.username = role + '.' + ref;
    url.password = password;
    return url.href;
}
export function asPreviewOwner(base: DatabaseAdapter, role: string, schema?: string): DatabaseAdapter {
    const transaction: Database['transaction'] = callback => base.transaction(async (tx) => {
        await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role));
        if (schema)
            await tx.execute('SET LOCAL search_path TO ' + quoteIdentifier(schema) + ', pg_catalog');
        return callback(tx);
    });
    return { ...base, transaction, execute: (query, parameters) => transaction(tx => tx.execute(query, parameters)), nextCounter: name => transaction(tx => tx.nextCounter(name)) };
}
// The administrator retains direct ADMIN/SET authority before either role can become a login.
export async function installPreviewSchema(admin: Database, owner: Database, plan: PreviewPlan, journal: ReceiptJournal, password: string) {
    if (!/^[A-Za-z0-9_-]{43,}$/.test(password))
        throw new ConfigurationError('A fresh random runtime password is required');
    const ownerRole = await createControlledRole(admin, plan.owner, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS', undefined, role => journal.role(role));
    await createControlledRole(admin, plan.runtime, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS', undefined, role => journal.role(role));
    await admin.transaction(async (tx) => {
        await tx.execute('CREATE SCHEMA ' + quoteIdentifier(plan.schema) + ' AUTHORIZATION ' + quoteIdentifier(plan.owner));
        await tx.execute('REVOKE ALL ON SCHEMA ' + quoteIdentifier(plan.schema) + ' FROM PUBLIC');
        const [{ oid }] = await tx.execute<{
            oid: number;
        }>('SELECT oid FROM pg_namespace WHERE nspname=$1', [plan.schema]);
        journal.schema({ name: plan.schema, oid, ownerOid: ownerRole.oid });
    });
    await applyMigrations(owner);
    await owner.transaction(async (tx) => {
        await reviewedRuntimeGrants(tx, plan.schema, plan.runtime);
        await tx.execute('UPDATE overwatch_policy SET site_role=$1,authority_epoch=authority_epoch+1 WHERE singleton=1', [plan.runtime]);
        // Historical migrations name the standard login. Rebind ONLY these isolated fixture policies.
        for (const table of dovetailObjects.tables.filter(name => !name.startsWith('feeding_') && !['_dovetail_migrations', 'overwatch_policy'].includes(name)))
            await tx.execute('ALTER POLICY dovetail_server ON ' + quoteIdentifier(plan.schema) + '.' + quoteIdentifier(table) + ' TO ' + quoteIdentifier(plan.runtime) + ' USING (true) WITH CHECK (true)');
        // The installation policy remains SELECT-only for the isolated serving identity.
        await tx.execute('ALTER POLICY overwatch_policy_runtime_read ON ' + quoteIdentifier(plan.schema) + '.overwatch_policy TO ' + quoteIdentifier(plan.runtime) + ' USING (true)');
        await assertPrivateDefaults(tx);
        await assertPrivateSchema(tx, plan.schema);
        await assertInventory(tx, plan.schema, dovetailObjects);
    });
    await admin.transaction(async (tx) => {
        const authority = journal.receipt.target.administrator;
        await assertRoleControl(tx, plan.owner, authority);
        await assertRoleControl(tx, plan.runtime, authority);
        // A SCRAM verifier prevents plaintext credentials from entering PostgreSQL DDL logs.
        await tx.execute('ALTER ROLE ' + quoteIdentifier(plan.runtime) + " LOGIN PASSWORD '" + scramVerifier(password) + "'");
    });
}
export async function publicFingerprint(admin: Database): Promise<string> {
    const hash = createHash('sha256');
    hash.update(JSON.stringify(await admin.execute(`SELECT c.relname,c.relkind,c.relrowsecurity,c.relacl::text,
    (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.attnotnull,a.attacl::text) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname`)));
    hash.update(JSON.stringify(await admin.execute(`SELECT p.polname,c.relname,p.polroles,p.polcmd,p.polpermissive,pg_get_expr(p.polqual,p.polrelid) AS using_expression,pg_get_expr(p.polwithcheck,p.polrelid) AS check_expression FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,p.polname`)));
    hash.update(JSON.stringify(await admin.execute(`SELECT p.proname,p.proargtypes::text,p.prosrc,p.proowner,p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY p.proname,p.proargtypes::text`)));
    hash.update(JSON.stringify(await admin.execute(`SELECT c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,t.tgname`)));
    hash.update(JSON.stringify(await admin.execute(`SELECT d.defaclnamespace,d.defaclobjtype,d.defaclacl::text FROM pg_default_acl d WHERE d.defaclrole=current_user::regrole ORDER BY d.defaclnamespace,d.defaclobjtype`)));
    for (const name of dovetailObjects.tables) {
        if ((await admin.execute("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=$1", [name])).length) {
            const rows = await admin.execute<{
                digest: string;
            }>('SELECT md5(row_to_json(t)::text) AS digest FROM public.' + quoteIdentifier(name) + ' t ORDER BY 1');
            hash.update(name + JSON.stringify(rows));
        }
    }
    return hash.digest('hex');
}
export function sourceFingerprint(): string {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split(/\r?\n/).filter(f => /\.(ts|tsx|sql|json)$/.test(f) || f === 'bun.lock').sort();
    const hash = createHash('sha256');
    for (const file of files)
        hash.update(file + '\0').update(readFileSync(file));
    return hash.digest('hex');
}
export function storageApi(config: ReturnType<typeof previewConfiguration>) {
    return async (path: string, init: RequestInit = {}) => fetch(config.url + '/storage/v1/' + path, { ...init, headers: { ...init.headers, apikey: config.key, 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30000) });
}
function save(path: string, value: unknown) { const temporary = path + '.tmp'; writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); renameSync(temporary, path); }
function insideLocal(path: string): string {
    const full = resolve(path), rel = relative(resolve('.local/preview-acceptance'), full);
    if (!rel || rel.startsWith('..') || isAbsolute(rel))
        throw new ConfigurationError('Preview receipts must be inside .local/preview-acceptance');
    return full;
}
export function loadPreviewReceipt(path: string): PreviewReceipt {
    const receipt = JSON.parse(readFileSync(insideLocal(path), 'utf8')) as PreviewReceipt;
    if (receipt.version !== 1 || !receipt.plan || !receipt.database || !['preparing', 'ready', 'complete'].includes(receipt.status))
        throw new ConfigurationError('Invalid preview receipt');
    const suffix = receipt.plan.schema?.slice('dovetail_preview_'.length), expected = previewPlan(receipt.plan.project, suffix);
    if (JSON.stringify(expected) !== JSON.stringify(receipt.plan))
        throw new ConfigurationError('Preview resource names or limits differ from their receipt');
    // The role/schema journal is persisted before each provisioning transaction commits.
    // Prefer it after a process interruption, when the outer receipt may lag behind.
    const journalPath = join(resolve(path, '..'), 'database.json');
    const durable = parseReceipt(JSON.parse(readFileSync(journalPath, 'utf8')));
    if (durable.id !== receipt.database.id || JSON.stringify(durable.target) !== JSON.stringify(receipt.database.target))
        throw new ConfigurationError('Preview database journal identity differs');
    receipt.database = durable;
    parseReceipt(receipt.database);
    if (receipt.database.roles.some(r => ![expected.owner, expected.runtime].includes(r.name)) || receipt.database.schemas.some(s => s.name !== expected.schema))
        throw new ConfigurationError('Unexpected preview recovery resources');
    return receipt;
}
export async function preparePreview(env: PreviewEnvironment, apply = false) {
    const config = previewConfiguration(env), plan = previewPlan(config.project), admin = createPostgresAdapter({ url: config.direct });
    let owner: DatabaseAdapter | undefined;
    try {
        const identity = await ownerIdentity(admin), [{ tls }] = await admin.execute<{
            tls: boolean;
        }>('SELECT ssl AS tls FROM pg_stat_ssl WHERE pid=pg_backend_pid()');
        if (!tls || !identity.serverVersion.startsWith('17.') || !identity.createRole && !identity.superuser)
            throw new ConfigurationError('Preview requires TLS, PostgreSQL 17 and owner role-creation authority');
        if (!apply)
            return { apply: false, plan, serverVersion: identity.serverVersion, changes: 'New isolated resources only; no deployment or public-schema migration' };
        mkdirSync(resolve('.local/preview-acceptance'), { recursive: true, mode: 0o700 });
        const directory = resolve('.local/preview-acceptance', plan.bucket);
        mkdirSync(directory, { recursive: false, mode: 0o700 });
        const journal = new ReceiptJournal(join(directory, 'database.json'), { ...identity, endpoint: endpointIdentity(config.direct) });
        const receipt: PreviewReceipt = { version: 1, plan, database: journal.receipt, createdAt: new Date().toISOString(), bucketCreatedAt: null, status: 'preparing', revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), fingerprint: sourceFingerprint(), publicBefore: await publicFingerprint(admin), dataApi: 'user-confirmed-disabled' };
        const path = join(directory, 'receipt.json'), persist = () => { receipt.database = journal.receipt; save(path, receipt); };
        persist();
        const secret = () => randomBytes(32).toString('base64url'), runtimePassword = secret();
        const accounts: PreviewAccount[] = (['IT', 'admin', 'member', 'view-only'] as const).map(role => ({ role, username: 'preview-' + role.toLowerCase(), password: secret() }));
        const privateEnv: Record<string, string> = { DATABASE_URL: previewRuntimeUrl(config.pooled, plan.runtime, runtimePassword), DOVETAIL_DATABASE_SCHEMA: plan.schema, DATABASE_POOL_SIZE: '1', DOVETAIL_STORAGE_ADAPTER: 'supabase', SUPABASE_URL: config.url, SUPABASE_STORAGE_SECRET_KEY: config.key, SUPABASE_STORAGE_BUCKET: plan.bucket, SESSION_SECRET: secret(), IT_LOGIN_SECRET: secret(), IT_TOTP_SECRET: Secret.fromHex(randomBytes(20).toString('hex')).base32, IT_LOGIN_PATH: '/it-' + randomBytes(24).toString('hex'), IT_CREDENTIAL_GENERATION: '1', NODE_ENV: 'production', DEV_INSECURE_LOCALHOST: 'false' };
        // Deployment origin remains unset until a separately authorized deployment has a canonical URL.
        const privatePath = join(directory, 'private.json');
        writeFileSync(privatePath, JSON.stringify({ environment: privateEnv, accounts }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        try {
            owner = asPreviewOwner(createPostgresAdapter({ url: config.direct, schema: plan.schema }), plan.owner);
            await installPreviewSchema(admin, owner, plan, journal, runtimePassword);
            persist();
            const bootstrap = { username: accounts[0].username, password: accounts[0].password, loginSecret: privateEnv.IT_LOGIN_SECRET, totpSecret: privateEnv.IT_TOTP_SECRET, loginPath: privateEnv.IT_LOGIN_PATH, generation: '1' };
            await bootstrapIt(owner, defaults, bootstrap);
            const result = await bootstrapIt(owner, defaults, { ...bootstrap, apply: true });
            if (!('uid' in result) || !result.uid)
                throw new ConfigurationError('Preview bootstrap did not return an IT UID');
            accounts[0].uid = result.uid;
            const service = createAccountService({ database: owner, config: defaults });
            for (const account of accounts.slice(1))
                account.uid = (await service.create(result.uid, { username: account.username, password: account.password, role: account.role })).uid;
            await (await discoverModules(resolve('modules'))).synchronize(owner);
            save(privatePath, { environment: privateEnv, accounts });
            const api = storageApi(config), prior = await api('bucket/' + plan.bucket);
            if (prior.status !== 404 && prior.status !== 400)
                throw new ConfigurationError('Refusing an existing or uninspectable preview bucket');
            const created = await api('bucket', { method: 'POST', body: JSON.stringify({ id: plan.bucket, name: plan.bucket, public: false, file_size_limit: plan.maximumBytes }) });
            if (!created.ok)
                throw new ConfigurationError('Private preview bucket creation failed; inspect receipt before recovery');
            const readback = await api('bucket/' + plan.bucket);
            if (!readback.ok)
                throw new ConfigurationError('Preview bucket readback failed; inspect receipt before recovery');
            const metadata = await readback.json() as {
                created_at: string;
                public: boolean;
                file_size_limit: number;
            };
            receipt.bucketCreatedAt = metadata.created_at;
            persist();
            if (metadata.public !== false || Number(metadata.file_size_limit) !== plan.maximumBytes)
                throw new ConfigurationError('Preview bucket privacy or ceiling mismatch');
            if (await publicFingerprint(admin) !== receipt.publicBefore)
                throw new ConfigurationError('Public database baseline changed during preparation');
            receipt.status = 'ready';
            persist();
            return { apply: true, project: plan.project, schema: plan.schema, bucket: plan.bucket, accounts: accounts.map(({ role, uid }) => ({ role, uid })), receipt: path, privateConfiguration: privatePath, serverVersion: identity.serverVersion, publicSchema: 'unchanged', deployed: false };
        }
        catch {
            persist();
            throw new ConfigurationError('Preview preparation stopped; resources are recorded in ' + path + '. Use inspect/guarded cleanup; credentials withheld');
        }
    }
    finally {
        await owner?.close();
        await admin.close();
    }
}
export async function inspectPreview(env: PreviewEnvironment, path: string) {
    const config = previewConfiguration(env), receipt = loadPreviewReceipt(path), { plan } = receipt;
    if (config.project !== plan.project)
        throw new ConfigurationError('Preview project differs from receipt');
    const admin = createPostgresAdapter({ url: config.direct }), owner = asPreviewOwner(createPostgresAdapter({ url: config.direct, schema: plan.schema }), plan.owner);
    let runtime: DatabaseAdapter | undefined;
    try {
        await cleanupFixtures(admin, receipt.database, config.direct); // Read-only ownership/dependency/identity preflight.
        await assertRoleControl(admin, plan.owner, receipt.database.target.administrator);
        await assertRoleControl(admin, plan.runtime, receipt.database.target.administrator);
        await assertInventory(owner, plan.schema, dovetailObjects);
        await assertPrivateSchema(owner, plan.schema);
        await owner.transaction(assertPrivateDefaults);
        const privateData = JSON.parse(readFileSync(join(resolve(path, '..'), 'private.json'), 'utf8')) as {
            environment: Record<string, string>;
            accounts: PreviewAccount[];
        };
        const runtimeUrl = new URL(privateData.environment.DATABASE_URL), expectedUrl = new URL(config.pooled);
        if (runtimeUrl.hostname !== expectedUrl.hostname || runtimeUrl.port !== '6543' || decodeURIComponent(runtimeUrl.username) !== plan.runtime + '.' + plan.project || runtimeUrl.searchParams.get('sslmode') !== 'require')
            throw new ConfigurationError('Private preview runtime endpoint differs');
        runtime = createPostgresAdapter({ url: runtimeUrl.href, schema: plan.schema });
        const [connection] = await runtime.execute<{
            role: string;
            prepared: number;
        }>('SELECT current_user AS role,(SELECT count(*)::integer FROM pg_prepared_statements) AS prepared');
        if (connection.role !== plan.runtime || connection.prepared !== 0)
            throw new ConfigurationError('Restricted unprepared pooled runtime check failed');
        const [forbidden] = await runtime.execute<Record<string, boolean>>(`SELECT has_schema_privilege(current_user,$1,'CREATE') AS schema_create,has_table_privilege(current_user,$2,'TRUNCATE') AS truncate,has_table_privilege(current_user,$3,'UPDATE,DELETE,TRUNCATE') AS log_mutation,has_table_privilege(current_user,$4,'SELECT,INSERT,UPDATE,DELETE') AS ledger,pg_has_role(current_user,$5,'SET') AS owner_set`, [plan.schema, plan.schema + '.accounts', plan.schema + '.logs', plan.schema + '._dovetail_migrations', plan.owner]);
        if (Object.values(forbidden).some(Boolean))
            throw new ConfigurationError('Preview runtime has forbidden privileges');
        const accounts = await runtime.execute<{
            role: string;
            status: string;
            uid: string;
            username: string;
            password_hash: string;
            it_credential_generation: string;
            it_credential_binding: string | null;
        }>('SELECT role,status,uid,username,password_hash,it_credential_generation::text,it_credential_binding FROM accounts ORDER BY role');
        if (accounts.length !== 4 || accounts.some(a => a.status !== 'active') || accounts.map(a => a.role).sort().join(',') !== ['IT', 'admin', 'member', 'view-only'].sort().join(','))
            throw new ConfigurationError('Preview account inventory differs');
        for (const row of accounts) {
            const credential = privateData.accounts.find(a => a.role === row.role);
            if (!credential || credential.uid !== row.uid || credential.username !== row.username || !await verifyPassword(credential.password, row.password_hash))
                throw new ConfigurationError('Disposable account credentials differ from their private record');
            if (row.role === 'IT' && (row.it_credential_generation !== privateData.environment.IT_CREDENTIAL_GENERATION || row.it_credential_binding !== await credentialBinding({ loginSecret: privateData.environment.IT_LOGIN_SECRET, totpSecret: privateData.environment.IT_TOTP_SECRET, generation: privateData.environment.IT_CREDENTIAL_GENERATION })))
                throw new ConfigurationError('Disposable IT generation binding differs');
        }
        const [{ rls }] = await owner.execute<{
            rls: number;
        }>("SELECT count(*)::integer AS rls FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r' AND relname<>'_dovetail_migrations' AND relrowsecurity", [plan.schema]);
        if (rls !== dovetailObjects.tables.filter(name => name !== '_dovetail_migrations').length)
            throw new ConfigurationError('Preview application RLS inventory differs');
        const response = await storageApi(config)('bucket/' + plan.bucket);
        if (!response.ok)
            throw new ConfigurationError('Preview bucket is unavailable');
        const bucket = await response.json() as {
            created_at: string;
            public: boolean;
            file_size_limit: number;
        };
        if (bucket.created_at !== receipt.bucketCreatedAt || bucket.public !== false || Number(bucket.file_size_limit) !== plan.maximumBytes)
            throw new ConfigurationError('Preview bucket identity/privacy/ceiling differs');
        return { project: plan.project, serverVersion: (await ownerIdentity(admin)).serverVersion, schema: plan.schema, bucket: plan.bucket, objectCount: Object.values(dovetailObjects).flat().length, rlsTables: rls, accounts: accounts.length, accountCredentials: 'verified privately', pooledRole: connection.role, preparedStatements: connection.prepared, ownerControl: true, providerExposure: 0, publicUnchanged: await publicFingerprint(admin) === receipt.publicBefore, sourceUnchanged: sourceFingerprint() === receipt.fingerprint, dataApi: receipt.dataApi, vercelAcceptance: existsSync(join(resolve(path, '..'), 'rehearsal.json')) ? 'See rehearsal journal; this inspection does not execute deployed checks' : 'not run; no deployment' };
    }
    finally {
        await runtime?.close();
        await owner.close();
        await admin.close();
    }
}
export async function cleanupPreview(env: PreviewEnvironment, path: string, apply = false) {
    const config = previewConfiguration(env), receipt = loadPreviewReceipt(path), { plan } = receipt;
    if (config.project !== plan.project)
        throw new ConfigurationError('Preview project differs from receipt');
    const admin = createPostgresAdapter({ url: config.direct });
    try {
        const sql = await cleanupFixtures(admin, receipt.database, config.direct), api = storageApi(config), response = await api('bucket/' + plan.bucket);
        if (response.status !== 404 && response.status !== 400 && !response.ok)
            throw new ConfigurationError('Cannot inspect preview bucket');
        const present = response.ok;
        if (present) {
            const metadata = await response.json() as {
                created_at: string;
                public: boolean;
            };
            if (!receipt.bucketCreatedAt || metadata.created_at !== receipt.bucketCreatedAt || metadata.public !== false)
                throw new ConfigurationError('Preview bucket identity differs; no deletion performed');
        }
        if (!apply)
            return { ...sql, apply: false, bucket: present ? plan.bucket : null, warning: 'Stop both disposable deployments before cleanup; all fixture data will be removed' };
        // Delete the unique bucket first; never recreate its name, so old signed capabilities cannot revive data.
        if (present) {
            const emptied = await api('bucket/' + plan.bucket + '/empty', { method: 'POST' });
            if (!emptied.ok)
                throw new ConfigurationError('Preview bucket empty failed; SQL resources preserved');
            const removed = await api('bucket/' + plan.bucket, { method: 'DELETE' });
            if (!removed.ok)
                throw new ConfigurationError('Preview bucket deletion failed; SQL resources preserved');
        }
        const removed = await cleanupFixtures(admin, receipt.database, config.direct, true);
        receipt.status = 'complete';
        receipt.database.status = 'complete';
        save(path, receipt);
        save(join(resolve(path, '..'), 'database.json'), receipt.database);
        return { ...removed, apply: true, bucketRemoved: true, privateFile: 'Retained locally for operator review; remove when no longer needed' };
    }
    finally {
        await admin.close();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [command = 'prepare', ...args] = process.argv.slice(2), apply = args.includes('--apply'), positionals = args.filter(a => a !== '--apply');
        if (args.some(a => a.startsWith('--') && a !== '--apply') || command === 'prepare' && positionals.length || !['prepare', 'inspect', 'cleanup'].includes(command) || command !== 'prepare' && positionals.length !== 1 || command === 'inspect' && apply)
            throw new ConfigurationError('Usage: bun run preview:acceptance prepare [--apply] | inspect RECEIPT | cleanup RECEIPT [--apply]');
        mkdirSync(resolve('.local/preview-acceptance'), { recursive: true, mode: 0o700 });
        console.log(JSON.stringify(command === 'prepare' ? await preparePreview(process.env, apply) : command === 'inspect' ? await inspectPreview(process.env, positionals[0]) : await cleanupPreview(process.env, positionals[0], apply)));
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Preview operation failed; connection credentials and provider responses withheld');
        process.exitCode = 1;
    }
}
