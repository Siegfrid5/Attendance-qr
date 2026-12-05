// Portable Postgres schema. All Drizzle symbols come through the single wrapper.
import { pgTable, text, bigint, integer, timestamp, jsonb, uniqueIndex, index, check, foreignKey, sql } from '../../core/lib/db.ts';
export * from './feeding.ts';
const time = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const roles = sql`('IT', 'admin', 'member', 'view-only')`;
// Only owner operations may update placement; changes must advance the authority epoch.
export const overwatchPolicy = pgTable('overwatch_policy', {
  singleton: integer('singleton').primaryKey().default(1),
  installationId: text('installation_id').notNull().default(sql`gen_random_uuid()::text`).unique(),
  mode: text('mode').notNull().default('local'),
  authorityEpoch: bigint('authority_epoch', { mode: 'bigint' }).notNull().default(sql`1`),
  managementAudience: text('management_audience').default('local'),
  gatewayProfile: text('gateway_profile'),
  siteRole: text('site_role').notNull().default('dovetail_runtime'), headRole: text('head_role'),
}, table => [
  check('overwatch_policy_singleton', sql`${table.singleton} = 1`),
  check('overwatch_policy_identity', sql`${table.installationId} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`),
  check('overwatch_policy_gateway', sql`(${table.mode} IN ('local','headless') AND ${table.gatewayProfile} IS NULL) OR (${table.mode} = 'wireless' AND ${table.gatewayProfile} IS NOT NULL AND ${table.gatewayProfile} IN ('direct','cloudflare'))`),
  check('overwatch_policy_placement', sql`${table.authorityEpoch} > 0 AND ${table.siteRole} ~ '^dovetail_[a-z0-9_]{1,54}$' AND
    ((${table.mode} = 'local' AND ${table.managementAudience} IS NOT NULL AND ${table.managementAudience} = 'local' AND ${table.headRole} IS NULL) OR
     (${table.mode} = 'headless' AND ${table.managementAudience} IS NULL AND ${table.headRole} IS NULL) OR
     (${table.mode} = 'wireless' AND ${table.managementAudience} IS NOT NULL AND ${table.headRole} IS NOT NULL AND ${table.managementAudience} ~ '^[0-9a-f-]{36}$' AND ${table.headRole} ~ '^dovetail_[a-z0-9_]{1,54}$' AND ${table.headRole} <> ${table.siteRole}))`),
]);
export const accounts = pgTable('accounts', {
  uid: text('uid').primaryKey(), username: text('username').notNull(),
  passwordHash: text('password_hash').notNull(), role: text('role').notNull(), subset: text('subset'),
  status: text('status').notNull().default('active'), createdAt: time('created_at').notNull().defaultNow(),
  createdBy: text('created_by'), lastLoginAt: time('last_login_at'),
  failedAttempts: integer('failed_attempts').notNull().default(0), lockedUntil: time('locked_until'), lastTotpStep:bigint('last_totp_step',{mode:'bigint'}),
  itCredentialGeneration:bigint('it_credential_generation',{mode:'bigint'}).notNull().default(sql`1`),itCredentialBinding:text('it_credential_binding'),
}, table => [
  uniqueIndex('accounts_username_lower_unique').on(sql`lower(${table.username})`),
  uniqueIndex('accounts_one_it').on(table.role).where(sql`${table.role} = 'IT'`),
  foreignKey({ columns: [table.createdBy], foreignColumns: [table.uid] }).onDelete('restrict'),
  check('accounts_role', sql`${table.role} IN ${roles}`),
  check('accounts_status', sql`${table.status} IN ('active','suspended','deleted')`),
  check('accounts_it_active', sql`${table.role} <> 'IT' OR ${table.status} = 'active'`),
  check('accounts_creator', sql`${table.createdBy} IS NOT NULL OR ${table.role} = 'IT'`),
  check('accounts_argon2id', sql`${table.passwordHash} LIKE '$argon2id$%'`),
  check('accounts_it_generation',sql`${table.itCredentialGeneration} > 0 AND ${table.itCredentialGeneration} <= 9007199254740991`),
  check('accounts_it_binding',sql`${table.itCredentialBinding} IS NULL OR ${table.itCredentialBinding} ~ '^[0-9a-f]{64}$'`),
  check('accounts_failed_attempts', sql`${table.failedAttempts} >= 0`),
]);
export const modules = pgTable('modules', {
  id: text('id').primaryKey(), name: text('name').notNull(), route: text('route').notNull().unique(),
  config: jsonb('config').notNull().default({}),
});
export const posts = pgTable('posts', {
  uid: text('uid').primaryKey(), revision: bigint('revision', {mode:'bigint'}).notNull().default(sql`1`), creatorUid: text('creator_uid').notNull().references(() => accounts.uid, { onDelete: 'restrict' }),
  module: text('module').notNull().references(() => modules.id, { onDelete: 'restrict' }),
  createdAt: time('created_at').notNull().defaultNow(), updatedAt: time('updated_at').notNull().defaultNow(), deletedAt: time('deleted_at'),
  data: jsonb('data'), storageKey: text('storage_key'), dataType: text('data_type').notNull(), mimeType: text('mime_type'),
  visibility: text('visibility').notNull().default('module'),
}, table => [
  check('posts_revision',sql`${table.revision} > 0`), index('posts_module').on(table.module), index('posts_creator').on(table.creatorUid),
  check('posts_visibility', sql`${table.visibility} IN ('owner','members','module')`),
  check('posts_data_type', sql`${table.dataType} IN ('integer','string','image','pdf','office-file')`),
  check('posts_payload', sql`(${table.dataType} IN ('integer','string') AND ${table.data} IS NOT NULL AND ${table.storageKey} IS NULL) OR (${table.dataType} IN ('image','pdf','office-file') AND ${table.data} IS NULL AND ${table.storageKey} IS NOT NULL)`),
]);
export const versions = pgTable('versions', {
  id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
  postUid: text('post_uid').notNull().references(() => posts.uid, { onDelete: 'cascade' }),
  actorUid: text('actor_uid').notNull(), createdAt: time('created_at').notNull().defaultNow(),
  snapshot: jsonb('snapshot').notNull(), storageKey: text('storage_key'),
}, table => [index('versions_post').on(table.postUid)]);
export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(), actorUid: text('actor_uid').notNull(),
  installationId: text('installation_id'), audience: text('audience'), authorityEpoch: bigint('authority_epoch', { mode: 'bigint' }), operatorRef: text('operator_ref'),
  accountUid: text('account_uid').references(() => accounts.uid, { onDelete: 'restrict' }),
  role: text('role').notNull(), createdAt: time('created_at').notNull().defaultNow(),
  lastSeenAt: time('last_seen_at').notNull().defaultNow(), idleExpiresAt: time('idle_expires_at').notNull(),
  maximumIdleMs: bigint('maximum_idle_ms', { mode: 'bigint' }).notNull().default(sql`0`),
  absoluteExpiresAt: time('absolute_expires_at').notNull(), revokedAt: time('revoked_at'),
}, table => [
  index('sessions_account').on(table.accountUid),
  index('sessions_guest_expiry').on(table.idleExpiresAt,table.absoluteExpiresAt).where(sql`${table.accountUid} IS NULL`),
  check('sessions_role', sql`${table.role} IN ${roles}`),
  check('sessions_expiry', sql`${table.idleExpiresAt} <= ${table.absoluteExpiresAt}`),
  check('sessions_idle_history', sql`${table.maximumIdleMs} >= 0`),
]);
export const logs = pgTable('logs', {
  sourceRole: text('source_role').notNull().default('legacy'), operatorRef: text('operator_ref'),
  id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
  actorUid: text('actor_uid'), action: text('action').notNull(), module: text('module'), targetUid: text('target_uid'),
  eventClass: text('event_class').notNull().default('mandatory'), eventKind: text('event_kind').notNull().default('legacy'),
  timestamp: time('timestamp').notNull().defaultNow(), outcome: text('outcome').notNull(), sessionId: text('session_id'), ip: text('ip'),
}, table => [
  index('logs_timestamp').on(table.timestamp),
  index('logs_retention').on(table.eventClass,table.eventKind,table.timestamp),
  check('logs_class', sql`${table.eventClass} IN ('mandatory','limitable')`),
  check('logs_kind', sql`${table.eventKind} IN ('legacy','it_action','authentication','account_mutation','post_mutation','module_mutation','maintenance','guest_visit','permission_denial','read','password_failure','session_failure','application_error')`),
  check('logs_mandatory_kind', sql`${table.eventClass} = 'mandatory' OR ${table.eventKind} IN ('guest_visit','permission_denial','read','password_failure','session_failure','application_error')`),
  check('logs_outcome', sql`${table.outcome} IN ('success','denied','error')`),
]);
export const uidCounter = pgTable('uid_counter', {
  name: text('name').primaryKey(), value: bigint('value', { mode: 'bigint' }).notNull().default(sql`0`),
}, table => [check('uid_counter_value', sql`${table.value} >= 0`), check('uid_counter_name', sql`${table.name} IN ('account','guest','post')`)]);
// A lifecycle row accounts for both copies; references deduplicate by final key.
export const storageObjects=pgTable('storage_objects',{
  id:text('id').primaryKey(), actorUid:text('actor_uid').notNull(),module:text('module').notNull(),
  itInstallationId:text('it_installation_id'),itAudience:text('it_audience'),itAuthorityEpoch:bigint('it_authority_epoch',{mode:'bigint'}),itSessionId:text('it_session_id'),
  intent:text('intent').notNull(),targetUid:text('target_uid'),expectedRevision:text('expected_revision'),
  dataType:text('data_type').notNull(),visibility:text('visibility').notNull(),
  stagingKey:text('staging_key').unique(),finalKey:text('final_key').notNull().unique(),
  state:text('state').notNull(),ceiling:bigint('ceiling',{mode:'bigint'}),chargedBytes:bigint('charged_bytes',{mode:'bigint'}),
  actualBytes:bigint('actual_bytes',{mode:'bigint'}),mimeType:text('mime_type'),sha256:text('sha256'),
  stagePresent:integer('stage_present').notNull().default(1),finalPresent:integer('final_present').notNull().default(1),
  capabilityExpiresAt:time('capability_expires_at').notNull(),createdAt:time('created_at').notNull().defaultNow(),
  leaseUntil:time('lease_until'),leaseToken:text('lease_token'),attachedPost:text('attached_post'),error:text('error'),
},t=>[
  index('storage_objects_cleanup').on(t.state,t.capabilityExpiresAt),
  check('storage_objects_state',sql`${t.state} IN ('pending','checking','verified','attached','delete_pending','deleted','unreconciled')`),
  check('storage_objects_charge',sql`${t.chargedBytes} IS NULL OR ${t.chargedBytes} >= 0`),
  check('storage_objects_size',sql`${t.ceiling} IS NULL OR ${t.ceiling} > 0`),
  check('storage_objects_presence',sql`${t.stagePresent} IN (0,1) AND ${t.finalPresent} IN (0,1)`),
]);

// Ephemeral admission counters, not request/audit records. Private under the runtime role.
export const rateWindows=pgTable('rate_windows',{
 keyHash:text('key_hash').notNull(),windowStart:bigint('window_start',{mode:'bigint'}).notNull(),windowSeconds:integer('window_seconds').notNull(),hits:integer('hits').notNull().default(1),expiresAt:time('expires_at').notNull(),
},t=>[uniqueIndex('rate_windows_key_window').on(t.keyHash,t.windowStart),index('rate_windows_expiry').on(t.expiresAt),check('rate_windows_positive',sql`${t.hits}>0 AND ${t.windowSeconds}>0`)]);
