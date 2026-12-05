// Owner-only deployment changes. No HTTP handler imports this module or its credentials.
import type { Database, DatabaseAdapter } from '../core/lib/db.ts';
import type { DovetailConfig, OverwatchPolicy } from '../core/lib/validate.ts';
import { validateOverwatchPolicy, validateConfig } from '../core/lib/validate.ts';
import { readOverwatchPolicy } from '../core/auth/overwatch-policy.ts';
import { ACCOUNT_LOCK } from '../core/session/session-manager.ts';
import { IT_CUTOVER_LOCK } from '../core/auth/it-authority.ts';
import { createLogger } from '../core/logging/logger.ts';
import { signCapability, verifyCapability } from '../core/lib/capabilities.ts';
import { assertSessionSecret } from '../core/session/tokens.ts';
import { assertOwnerReady } from './owner-context.ts';
import { reviewedRuntimeGrants, quoteIdentifier, scramVerifier, assertRoleControl, assertRuntimePrivileges } from './database-admin.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { validatePassword } from '../core/lib/password.ts';
import { hashPassword } from '../core/auth/password.ts';
import { createUidGenerator } from '../core/uid/generator.ts';
import { newSessionToken } from '../core/session/tokens.ts';
import defaults from '../dovetail.config.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PREVIEW_LIFETIME_MS = 300000;
const CONFIRMATION_DOMAIN = 'dovetail:owner-overwatch-mode:v1';
export interface ModeIntent {
  readonly installationId: string;
  readonly expectedEpoch: string;
  readonly mode: OverwatchPolicy['mode'];
  readonly headRole?: string;
  readonly audience?: string;
  readonly gatewayProfile?: 'direct' | 'cloudflare';
  readonly apply?: boolean;
  readonly confirmation?: string;
}
interface ModeConfirmation {
  readonly before: OverwatchPolicy;
  readonly mode: OverwatchPolicy['mode'];
  readonly headRole: string | null;
  readonly audience: string | null;
  readonly gatewayProfile: OverwatchPolicy['gatewayProfile'];
  readonly expires: number;
}
export type ModeResult = { readonly apply: false; readonly installationId: string; readonly from: OverwatchPolicy['mode']; readonly to: OverwatchPolicy['mode']; readonly gatewayProfile: OverwatchPolicy['gatewayProfile']; readonly epoch: string; readonly confirmation: string } |
  { readonly apply: true; readonly installationId: string; readonly mode: OverwatchPolicy['mode']; readonly gatewayProfile: OverwatchPolicy['gatewayProfile']; readonly epoch: string; readonly deploymentVerification: string };

export async function provisionHead(database: Database, role: string, password: string): Promise<{ role: string; created: true }> {
  try {
    if (!/^dovetail_[a-z0-9_]{1,54}$/.test(role) || role === 'dovetail_runtime') throw new ConfigurationError('Distinct reviewed head role required');
    const verifier = scramVerifier(password);
    return await database.transaction(async function createHead(tx): Promise<{ role: string; created: true }> {
      await assertOwnerReady(tx);
      if ((await tx.execute('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).length) throw new ConfigurationError('Head role already exists; review it explicitly');
      const [{ owner }] = await tx.execute<{ owner: string }>('SELECT current_user AS owner');
      await tx.execute('CREATE ROLE ' + quoteIdentifier(role) + " NOLOGIN PASSWORD '" + verifier + "' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS");
      const [{ admin }] = await tx.execute<{ admin: boolean }>("SELECT COALESCE(bool_or(admin_option),false) AS admin FROM pg_auth_members WHERE roleid=$1::regrole AND member=current_user::regrole", [role]);
      await tx.execute('GRANT ' + quoteIdentifier(role) + ' TO ' + quoteIdentifier(owner) + (admin ? ' WITH INHERIT FALSE, SET TRUE' : ' WITH ADMIN TRUE, INHERIT FALSE, SET TRUE'));
      await assertRoleControl(tx, role, owner);
      const schema = await assertOwnerReady(tx);
      await reviewedRuntimeGrants(tx, schema, role);
      await tx.execute('ALTER ROLE ' + quoteIdentifier(role) + ' LOGIN');
      return { role, created: true };
    });
  } catch (error) { throw error; }
}

export async function changeOverwatchMode(database: Database, config: DovetailConfig, ownerSecret: string, input: ModeIntent): Promise<ModeResult> {
  try {
    assertSessionSecret(ownerSecret);
    if (!['local', 'headless', 'wireless'].includes(input.mode) || !/^[1-9][0-9]*$/.test(input.expectedEpoch))
      throw new ConfigurationError('Explicit valid mode and expected authority epoch required');
    const headRole = input.mode === 'wireless' ? input.headRole ?? null : null;
    const audience = input.mode === 'local' ? 'local' : input.mode === 'wireless' ? input.audience ?? null : null;
    const gatewayProfile = input.mode === 'wireless' ? input.gatewayProfile ?? null : null;
    if (input.mode === 'wireless' && gatewayProfile !== 'direct' && gatewayProfile !== 'cloudflare' ||
        input.mode !== 'wireless' && input.gatewayProfile !== undefined)
      throw new ConfigurationError('Wireless requires an explicit direct or cloudflare gateway; other modes do not accept one');
    if (input.mode === 'wireless' && (!headRole || !/^dovetail_[a-z0-9_]{1,54}$/.test(headRole) || !audience || !/^[a-f0-9-]{36}$/.test(audience)))
      throw new ConfigurationError('Wireless requires a provisioned head role and UUID audience');
    const logger = createLogger({ database, config });
    return await logger.transaction(async function modeTransaction(tx): Promise<ModeResult> {
      await assertOwnerReady(tx);
      await tx.execute(ACCOUNT_LOCK);
      await tx.execute(IT_CUTOVER_LOCK);
      const before = await readOverwatchPolicy(tx, input.installationId);
      validateOverwatchPolicy([{ ...before, mode: input.mode, headRole, managementAudience: audience, gatewayProfile, authorityEpoch: (BigInt(before.authorityEpoch) + 1n).toString() }]);
      if (before.authorityEpoch !== input.expectedEpoch || headRole === before.siteRole)
        throw new ConfigurationError('Overwatch policy changed or head role is not distinct; preview again');
      if (before.mode === 'wireless' && input.mode === 'wireless' && (headRole === before.headRole || audience === before.managementAudience))
        throw new ConfigurationError('Wireless trust replacement requires a new head role and audience to fence the former deployment');
      if (headRole) {
        const [role] = await tx.execute<Record<string, boolean>>('SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolbypassrls FROM pg_roles WHERE rolname=$1', [headRole]);
        if (!role || Object.values(role).some(Boolean)) throw new ConfigurationError('Head role must exist with restricted attributes');
        const [{ owner }] = await tx.execute<{ owner: string }>('SELECT current_user AS owner');
        await assertRoleControl(tx, headRole, owner);
        await assertRuntimePrivileges(tx, await assertOwnerReady(tx), headRole);
      }
      const [{ now }] = await tx.execute<{ now: Date | string }>('SELECT clock_timestamp() AS now');
      const at = new Date(now).getTime();
      const intent = { before, mode: input.mode, headRole, audience, gatewayProfile };
      const confirmation = await signCapability(ownerSecret, CONFIRMATION_DOMAIN, { ...intent, expires: at + PREVIEW_LIFETIME_MS });
      if (!input.apply) return { apply: false, installationId: before.installationId, from: before.mode, to: input.mode, gatewayProfile, epoch: before.authorityEpoch, confirmation };
      const accepted = await verifyCapability<ModeConfirmation>(ownerSecret, CONFIRMATION_DOMAIN, input.confirmation ?? '');
      if (!Number.isFinite(accepted.expires) || accepted.expires <= at || accepted.expires > at + PREVIEW_LIFETIME_MS ||
          JSON.stringify({ before: accepted.before, mode: accepted.mode, headRole: accepted.headRole, audience: accepted.audience, gatewayProfile: accepted.gatewayProfile }) !== JSON.stringify(intent))
        throw new ConfigurationError('Missing, expired or changed Overwatch preview; preview again');
      const nextEpoch = (BigInt(before.authorityEpoch) + 1n).toString();
      await tx.execute('UPDATE overwatch_policy SET mode=$1,authority_epoch=$2,management_audience=$3,head_role=$4,gateway_profile=$5 WHERE singleton=1', [input.mode, nextEpoch, audience, headRole, gatewayProfile]);
      await tx.execute("UPDATE sessions SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE role='IT'");
      await tx.audit({ kind: 'maintenance', action: 'overwatch_mode_changed', module: 'overwatch', targetUid: before.installationId, outcome: 'success' });
      return { apply: true, installationId: before.installationId, mode: input.mode, gatewayProfile, epoch: nextEpoch,
        deploymentVerification: 'Required: retire incompatible deployments and verify legacy provider capability expiry before declaring activation complete' };
    });
  } catch (error) { throw error; }
}

export type AdminBootstrapResult = { readonly apply: false; readonly installationId: string; readonly username: string; readonly confirmation: string } |
  { readonly apply: true; readonly uid: string; readonly username: string; readonly mode: 'headless' };
export async function bootstrapHeadlessAdmin(database: Database, config: DovetailConfig, ownerSecret: string,
  input: { readonly username: string; readonly password: string; readonly apply?: boolean; readonly confirmation?: string }): Promise<AdminBootstrapResult> {
  try {
    assertSessionSecret(ownerSecret);
    if (!input.username.trim() || input.username.length > 256) throw new ConfigurationError('First admin username required');
    validatePassword(input.password, config.roles.password);
    const policy = await database.transaction(async function inspect(tx): Promise<OverwatchPolicy> {
      await assertOwnerReady(tx);
      const observed = await readOverwatchPolicy(tx);
      if (observed.mode !== 'headless' || (await tx.execute('SELECT uid FROM accounts LIMIT 1')).length)
        throw new ConfigurationError('First-admin bootstrap requires headless mode and an empty account table');
      return observed;
    });
    const domain = 'dovetail:owner-headless-admin:v1', username = input.username.trim();
    const confirmation = await signCapability(ownerSecret, domain, { installationId: policy.installationId, epoch: policy.authorityEpoch,
      username, expires: Date.now() + PREVIEW_LIFETIME_MS });
    if (!input.apply) return { apply: false, installationId: policy.installationId, username, confirmation };
    const accepted = await verifyCapability<{ installationId: string; epoch: string; username: string; expires: number }>(ownerSecret, domain, input.confirmation ?? '');
    if (accepted.installationId !== policy.installationId || accepted.epoch !== policy.authorityEpoch || accepted.username !== username ||
        !Number.isFinite(accepted.expires) || accepted.expires <= Date.now() || accepted.expires > Date.now() + PREVIEW_LIFETIME_MS)
      throw new ConfigurationError('Missing or stale headless bootstrap confirmation');
    const dormantLength = Math.min(config.roles.password.maximumBytes, Math.max(43, config.roles.password.minimumLength));
    const dormantPassword = Array.from({ length: Math.ceil(dormantLength / 43) }, newSessionToken).join('').slice(0, dormantLength);
    const adminHash = await hashPassword(input.password, config.roles.password), dormantHash = await hashPassword(dormantPassword, config.roles.password);
    return await createLogger({ database, config }).transaction(async function bootstrap(tx): Promise<AdminBootstrapResult> {
      await tx.execute(ACCOUNT_LOCK); await tx.execute(IT_CUTOVER_LOCK); await assertOwnerReady(tx);
      const fresh = await readOverwatchPolicy(tx);
      if (fresh.mode !== 'headless' || fresh.authorityEpoch !== policy.authorityEpoch || (await tx.execute('SELECT uid FROM accounts LIMIT 1')).length)
        throw new ConfigurationError('Bootstrap observations changed; preview again');
      const uid = createUidGenerator({ counter: tx, config: config.uid }), itUid = await uid.account('IT'), adminUid = await uid.account('admin');
      // Keep required creator provenance without ever enabling an application IT login.
      await tx.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ($1,$2,$3,'IT')", [itUid, 'overwatch-disabled-' + crypto.randomUUID(), dormantHash]);
      await tx.execute("INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ($1,$2,$3,'admin',$4)", [adminUid, username, adminHash, itUid]);
      await tx.audit({ kind: 'maintenance', action: 'headless_admin_bootstrapped', module: 'accounts', targetUid: adminUid, outcome: 'success' });
      return { apply: true, uid: adminUid, username, mode: 'headless' };
    });
  } catch (error) { throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let database: DatabaseAdapter | undefined;
  try {
    const [command, ...args] = process.argv.slice(2);
    function argument(name: string): string | undefined { return args.find(function matching(arg): boolean { return arg.startsWith('--' + name + '='); })?.slice(name.length + 3); }
    if (!['inspect', 'provision-head', 'mode', 'bootstrap-admin'].includes(command) || args.some(function invalid(arg): boolean { return arg !== '--apply' && !/^--(?:installation|epoch|mode|role|audience|gateway|confirm)=.+$/.test(arg); }))
      throw new ConfigurationError('Usage: overwatch inspect|provision-head|mode|bootstrap-admin --installation=UUID --epoch=N --mode=MODE [--role=NAME --audience=UUID --gateway=direct|cloudflare] [--apply --confirm=PREVIEW]');
    if (!process.env.DATABASE_URL_DIRECT) throw new ConfigurationError('DATABASE_URL_DIRECT required for owner Overwatch operations');
    database = createPostgresAdapter({ url: process.env.DATABASE_URL_DIRECT, schema: process.env.DOVETAIL_DATABASE_SCHEMA ?? 'public' });
    let result: object;
    if (command === 'inspect') result = await database.transaction(async function inspect(tx): Promise<OverwatchPolicy> { await assertOwnerReady(tx); return readOverwatchPolicy(tx); });
    else if (command === 'provision-head') result = await provisionHead(database, argument('role') ?? '', process.env.DATABASE_HEAD_PASSWORD ?? '');
    else if (command === 'bootstrap-admin') result = await bootstrapHeadlessAdmin(database, defaults, process.env.OVERWATCH_OWNER_SECRET ?? '', {
      username: process.env.ADMIN_BOOTSTRAP_USERNAME ?? '', password: process.env.ADMIN_BOOTSTRAP_PASSWORD ?? '', apply: args.includes('--apply'), confirmation: argument('confirm') });
    else {
      const mode = validateConfig({ ...defaults, overwatch: { mode: argument('mode'), duty: 'site', installationId: argument('installation') } }).overwatch.mode;
      const gateway = argument('gateway');
      if (gateway !== undefined && gateway !== 'direct' && gateway !== 'cloudflare') throw new ConfigurationError('Unknown Overwatch gateway profile');
      result = await changeOverwatchMode(database, defaults, process.env.OVERWATCH_OWNER_SECRET ?? '', { installationId: argument('installation') ?? '', expectedEpoch: argument('epoch') ?? '',
        mode, headRole: argument('role'), audience: argument('audience'), gatewayProfile: gateway, apply: args.includes('--apply'), confirmation: argument('confirm') });
    }
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof ConfigurationError ? error.message : '[Overwatch] Owner operation failed; private details withheld.'); process.exitCode = 1;
  } finally { await database?.close(); }
}
