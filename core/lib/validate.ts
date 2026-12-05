// The only Zod boundary. Validate config and account inputs without exposing credentials.
import type { HookEntry } from '../logging/hooks.ts';
import { z } from 'zod';
export { z };
import { ConfigurationError, InputValidationError } from '../errors/index.ts';
import { grantActions } from '../rbac/policy-engine.ts';
import { profiles } from '../../config/limits.config.ts';
import { ACTIONS } from '../rbac/reason-codes.ts';
const roleNames = ['IT', 'admin', 'member', 'view-only'] as const;
const positive = z.number().int().positive();
const grantMap = z.record(z.string().min(1), z.array(z.enum(ACTIONS)).refine(value => new Set(value).size === value.length, 'Duplicate grant action'));
const expiry = z.object({ idleSeconds: positive, absoluteSeconds: positive }).strict()
  .refine(value => value.idleSeconds <= value.absoluteSeconds, 'Idle expiry must not exceed absolute expiry');
const overwatchSchema = z.object({ mode: z.enum(['local', 'headless', 'wireless']), duty: z.enum(['site', 'head']),
  installationId: z.string().uuid().optional(), audience: z.string().uuid().optional(), gateway: z.enum(['direct', 'cloudflare']).optional() }).strict()
  .refine(value => value.duty === 'site' || value.mode === 'wireless', 'Only wireless permits a private head')
  .refine(value => value.mode !== 'wireless' || !!value.installationId, 'Wireless requires an installation identity')
  .refine(value => value.duty !== 'head' || !!value.audience, 'Private head requires its management audience')
  .refine(value => value.duty === 'head' || value.audience === undefined, 'Only a private head accepts a management audience')
  .refine(value => value.duty === 'head' ? value.gateway !== undefined : value.gateway === undefined, 'Only a private head requires an explicit gateway profile');
const overwatchPolicySchema = z.object({
  installationId: z.string().uuid(), mode: z.enum(['local', 'headless', 'wireless']), authorityEpoch: z.string().regex(/^[1-9][0-9]*$/),
  managementAudience: z.string().nullable(), siteRole: z.string().regex(/^dovetail_[a-z0-9_]{1,54}$/), headRole: z.string().regex(/^dovetail_[a-z0-9_]{1,54}$/).nullable(),
  gatewayProfile: z.enum(['direct', 'cloudflare']).nullable(),
}).strict().refine(function consistentPlacement(value): boolean {
  if (value.mode === 'local') return value.managementAudience === 'local' && value.headRole === null && value.gatewayProfile === null;
  if (value.mode === 'headless') return value.managementAudience === null && value.headRole === null && value.gatewayProfile === null;
  return z.string().uuid().safeParse(value.managementAudience).success && value.headRole !== null && value.headRole !== value.siteRole && value.gatewayProfile !== null;
},
  'Inconsistent Overwatch placement');
const configSchema = z.object({
  adapters: z.object({ database: z.string().min(1), storage: z.string().min(1), hosting: z.string().min(1) }).strict(),
  overwatch: overwatchSchema,
  http:z.object({authBodyBytes:positive.max(1048576),jsonBodyBytes:positive.max(16777216),uploadTimeoutMs:positive.max(300000),preAuthSeconds:positive.max(600),maximumConcurrentHashes:positive.max(32),maximumConcurrentRequests:positive.nullable().default(null),itIpAllowlist:z.array(z.string().min(1))}).strict(),
  roles: z.object({
    adminManagesAdmins: z.boolean(), adminSlots: positive.nullable(),
    subsets: z.record(z.string().min(1), z.object({ grants: grantMap }).strict()),
    password: z.object({
      minimumLength: positive, maximumBytes: positive, algorithm: z.literal('argon2id'),
      memoryCost: z.number().int().min(19456), timeCost: z.number().int().min(2),
    }).strict().refine(value => value.maximumBytes >= value.minimumLength, 'Maximum password bytes must accommodate the minimum length'),
    lockout: z.object({ failedAttempts: positive, durationSeconds: positive }).strict(),
  }).strict(),
  permissions: z.object({
    grants: z.object(Object.fromEntries(roleNames.map(role => [role, grantMap.optional()])) as Record<Role, z.ZodOptional<typeof grantMap>>).strict()
      .superRefine((grants, context) => {
        for (const role of roleNames) {
          if (Object.hasOwn(grants, role) && grants[role] === undefined)
            context.addIssue({ code: 'custom', path: [role], message: 'permissions.grants.' + role + ': Grant entry must be defined; omit the role or use an empty grant map' });
        }
      }),
    membersViewOtherMembers: z.boolean(),
    modules: z.record(z.string().min(1), z.object({ membersViewOtherMembers: z.boolean().optional() }).strict()),
    cleanupModules: z.array(z.string()).nullable(),
  }).strict(),
  uid: z.object({
    strategy: z.literal('default'),
    codes: z.object(Object.fromEntries(roleNames.map(role => [role, z.string().regex(role === 'view-only' ? /^[0-9]{3}$/ : /^(?:[0-9]{3}|[A-Za-z]+)$/)])) as Record<Role, z.ZodString>).strict()
      .refine(value => new Set(Object.values(value)).size === 4, 'UID codes must be unique'),
    timezone: z.string().refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }),
    accountWidth: positive, postWidth: positive,
  }).strict(),
  session: z.object({
    transport: z.enum(['cookie', 'header']), store: z.literal('database'), touchWindowSeconds: positive,
    development: z.object({ insecureLocalhost: z.boolean() }).strict(),
    cookie: z.object({ name: z.string().regex(/^[A-Za-z0-9_-]+$/), httpOnly: z.literal(true), secure: z.boolean(), sameSite: z.enum(['Lax', 'Strict']) }).strict(),
    csrf: z.literal(true), expiry: z.object(Object.fromEntries(roleNames.map(role => [role, expiry])) as Record<Role, typeof expiry>).strict(),
  }).strict().refine(value => (value.cookie.secure || (value.development.insecureLocalhost && value.cookie.name === 'dovetail_session')) && roleNames.every(role => value.touchWindowSeconds < value.expiry[role].idleSeconds), 'Invalid localhost cookie exception or touch window').refine(value => roleNames.slice(1).every(role => value.expiry.IT.idleSeconds <= value.expiry[role].idleSeconds && value.expiry.IT.absoluteSeconds <= value.expiry[role].absoluteSeconds), 'IT must have the shortest session limits'),
  limits: z.object({ profile: z.enum(['free', 'standard', 'unbounded']), overrides: z.record(z.string(), z.unknown()) }).strict(),
  logging: z.object({
    hookTimeoutMs: positive,
    hooks: z.array(z.union([z.function(), z.object({ handler: z.function(), timeoutMs: positive.optional() }).strict()])),
  }).strict(),
}).strict();
export function validateConfig(config: unknown): DovetailConfig {
  const result = configSchema.safeParse(config);
  if (!result.success) throw new ConfigurationError(result.error.message);
  const value = result.data;
  resolveLimits(value.limits);
  const base = value.permissions.grants.admin ?? {};
  for (const [id, subset] of Object.entries(value.roles.subsets)) {
    for (const module of new Set(['*', ...Object.keys(base), ...Object.keys(subset.grants)])) {
      for (const action of grantActions(subset.grants, module)) {
        if (!grantActions(base, module).includes(action))
          throw new ConfigurationError('Subset "' + id + '" exceeds admin grant: module "' + module + '", action "' + action + '"');
      }
    }
  }
  return value as DovetailConfig;
}
export type OverwatchConfig = z.infer<typeof overwatchSchema>;
export type OverwatchPolicy = Readonly<z.infer<typeof overwatchPolicySchema>>;
export function validateOverwatchPolicy(input: unknown, expectedInstallationId?: string): OverwatchPolicy {
  const parsed = z.array(overwatchPolicySchema).length(1).safeParse(input);
  const expected = z.string().uuid().optional().safeParse(expectedInstallationId);
  if (!parsed.success || !expected.success)
    throw new ConfigurationError('Missing or unsupported Overwatch installation policy; run owner migrations and grant-runtime');
  const policy = parsed.data[0];
  if (expected.data !== undefined && policy.installationId !== expected.data)
    throw new ConfigurationError('Overwatch installation identity differs from the configured target');
  return policy;
}
const accountFields = z.object({
  username: z.string().trim().min(1), password: z.string(), role: z.enum(roleNames),
  subset: z.string().min(1).nullable(), status: z.enum(['active', 'suspended', 'deleted']),
}).strict();
const createAccount = accountFields.extend({
  subset: accountFields.shape.subset.default(null), status: accountFields.shape.status.default('active'),
});
const updateAccount = accountFields.partial().extend({
  expected: accountFields.pick({ role: true, subset: true, status: true }).optional(),
}).refine(value => Object.keys(value).some(key => key !== 'expected') && Object.values(value).every(field => field !== undefined), 'Account update must contain defined fields');
export function validateAccountInput(input: unknown, partial?: false): CreateAccountInput;
export function validateAccountInput(input: unknown, partial: true): UpdateAccountInput;
export function validateAccountInput(input: unknown, partial: boolean): CreateAccountInput | UpdateAccountInput;
export function validateAccountInput(input: unknown, partial = false) {
  const result = (partial ? updateAccount : createAccount).safeParse(input);
  if (!result.success) throw new InputValidationError(result.error.message);
  return result.data;
}

// Profiles merge only known keys, then validate the complete policy at startup.
const nullablePositive = positive.nullable();
const limitable = z.object({ enabled: z.boolean(), sampling: z.number().min(0).max(1), retentionDays: nullablePositive, perWindow: nullablePositive }).strict();
const limitsSchema = z.object({
  requests: z.object({ windowSeconds: positive, perKey: nullablePositive,
    login:z.object({windowSeconds:positive,ip:positive.max(1000000),account:positive.max(1000000)}).strict(),
    itLogin:z.object({windowSeconds:positive,ip:positive.max(1000000),account:positive.max(1000000)}).strict(),
    guestCreation:z.object({windowSeconds:positive,perKey:nullablePositive}).strict(),
  }).strict(),
  logging: z.object({
    guest_visit: limitable, permission_denial: limitable, read: limitable, password_failure: limitable, session_failure: limitable, application_error: limitable,
    maintenance: z.object({ batchSize: positive.max(500), lockTimeoutMs: positive, statementTimeoutMs: positive }).strict()
      .refine(value => value.lockTimeoutMs < value.statementTimeoutMs, 'Maintenance lock timeout must be shorter than statement timeout'),
  }).strict(),
  storage: z.object({ maximumFileBytes: nullablePositive, quotaBytes: nullablePositive, abandonedUploadHours: positive }).strict(),
  database: z.object({ softCapBytes: nullablePositive }).strict(),
  sessions: z.object({ liveGuestCap: nullablePositive, onGuestCapacity: z.enum(['anonymous', 'deny']), opportunisticCleanupBatch: positive.max(50), cleanupBatch: positive.max(1000) }).strict(),
  versions: z.object({ historyDepth: nullablePositive }).strict(),
}).strict();
export function resolveLimits({ profile, overrides = {} }: { profile: LimitsProfile; overrides?: Record<string, unknown> }): ResolvedLimits {
  if (!Object.hasOwn(profiles, profile)) throw new ConfigurationError('Unknown limits profile');
  function merge(base: Record<string, unknown>, changes: unknown): Record<string, unknown> {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new ConfigurationError('Limits overrides must be objects');
    for (const [key, value] of Object.entries(changes)) {
      if (!Object.hasOwn(base, key)) throw new ConfigurationError('Unknown limits key: ' + key);
      base[key] = base[key] && typeof base[key] === 'object' ? merge(base[key] as Record<string, unknown>, value) : value;
    }
    return base;
  }
  const result = limitsSchema.safeParse(merge(structuredClone(profiles[profile]) as unknown as Record<string, unknown>, overrides));
  if (!result.success) throw new ConfigurationError(result.error.message);
  return result.data;
}

export type HttpConfig = DovetailConfig['http'];
export type Role = typeof roleNames[number];
export type GrantMap = z.infer<typeof grantMap>;
export type CreateAccountInput = z.infer<typeof createAccount>;
export type UpdateAccountInput = z.infer<typeof updateAccount>;
export type AccountStatus = CreateAccountInput['status'];
export type DovetailConfig = Omit<z.infer<typeof configSchema>, 'logging' | 'limits'> & {
  logging: Omit<z.infer<typeof configSchema>['logging'], 'hooks'> & { hooks: HookEntry[] };
  limits: LimitsConfig;
};
export type RolesConfig = DovetailConfig['roles'];
export type PermissionsConfig = DovetailConfig['permissions'];
export type UidConfig = DovetailConfig['uid'];
export type SessionConfig = DovetailConfig['session'];
export type LoggingConfig = DovetailConfig['logging'];
export type LimitsConfig = Omit<z.infer<typeof configSchema>['limits'], 'overrides'> & { overrides: LimitsOverrides };
export type LimitsProfile = LimitsConfig['profile'];
export type ResolvedLimits = z.infer<typeof limitsSchema>;

type PartialValues<T> = { [K in keyof T]?: T[K] extends object ? PartialValues<T[K]> : T[K] };
export type LimitsOverrides = PartialValues<ResolvedLimits>;

// Module definitions are trusted code, but their metadata must still have a closed shape.
const moduleActions=z.array(z.enum(ACTIONS));
const moduleSchema=z.object({
  id:z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).refine(id=>id!=='accounts','accounts is reserved'),
  name:z.string().min(1).max(128),route:z.string().regex(/^\/(?:[a-z0-9]+(?:[/-][a-z0-9]+)*)?$/),
  dataTypes:z.array(z.enum(['integer','string','image','pdf','office-file'])).refine(v=>new Set(v).size===v.length).default([]),
  maximumBytes:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0), publicRead:z.boolean().optional(),
  display:z.object({label:z.string().max(128).optional(),description:z.string().max(2048).optional()}).strict().optional(),
  permissions:z.object(Object.fromEntries(roleNames.map(role=>[role,moduleActions.optional()])) as Record<Role,z.ZodOptional<typeof moduleActions>>).strict().optional(),
  session:z.object({authenticated:z.boolean().optional(),maximumAgeSeconds:positive.optional(),idleSeconds:positive.optional()}).strict().optional(),
  ingestion:z.function().optional(),
}).strict().refine(value => value.dataTypes.length > 0 ? value.maximumBytes > 0 : value.maximumBytes === 0 && !value.ingestion, 'Post modules require data types and a positive byte limit together');
export function validateModuleDefinition(input:unknown):import('../modules/registry.ts').RegisteredModule {
  const result=moduleSchema.safeParse(input);
  if(!result.success)throw new ConfigurationError(result.error.message);
  return result.data as import('../modules/registry.ts').RegisteredModule;
}

// Closed HTTP envelopes stay at the same Zod boundary as configuration and account validation.
const httpPost=z.object({dataType:z.enum(['integer','string','image','pdf','office-file']),data:z.union([z.number(),z.string()]).optional(),visibility:z.enum(['owner','members','module']),uploadId:z.string().min(1).optional()}).strict();
const revision=z.string().regex(/^[1-9][0-9]*$/);
const httpInputs={
 post:httpPost,'post-update':z.object({expectedRevision:revision,input:httpPost}).strict(),revision:z.object({expectedRevision:revision}).strict(),
 upload:z.object({module:z.string().min(1),input:httpPost,targetUid:z.string().min(1).optional(),expectedRevision:revision.optional()}).strict(),
 'upload-complete':z.object({mime:z.string().min(1).max(256).optional()}).strict(),
 'cleanup-preview':z.object({selection:z.object({posts:z.array(z.string().min(1)).max(500).optional(),versions:z.array(revision).max(500).optional()}).strict(),batch:z.number().int().min(1).max(500).optional()}).strict(),
 'cleanup-confirm':z.object({confirmation:z.string().min(1).max(200000)}).strict(),
};
export type HttpInputKind = keyof typeof httpInputs;
export type HttpInput<K extends HttpInputKind> = z.output<(typeof httpInputs)[K]>;
export function validateHttpInput<K extends HttpInputKind>(kind: K, input: unknown): HttpInput<K> {
  const parsed = httpInputs[kind].safeParse(input);
  if (!parsed.success) throw new InputValidationError('Invalid ' + kind + ' input');
  // TypeScript loses the key/output correlation on the schema lookup; parsing uses that exact key.
  return parsed.data as HttpInput<K>;
}
const itFileCapability = z.object({ operation: z.enum(['upload', 'download']), key: z.string().min(1).max(1024),
  installationId: z.string().uuid(), audience: z.string().min(1).max(128), epoch: z.string().regex(/^[1-9][0-9]*$/),
  sessionId: z.string().regex(/^[a-f0-9]{64}$/), operatorRef: z.string().regex(/^[a-f0-9]{64}$/).nullable(), expires: z.number().int().positive() }).strict();
export type ItFileCapability = Readonly<z.infer<typeof itFileCapability>>;
export function validateItFileCapability(input: unknown): ItFileCapability {
  const result = itFileCapability.safeParse(input);
  if (!result.success) throw new InputValidationError('Invalid IT file capability');
  return result.data;
}

// Public wire schemas are exercised against real responses and generate the checked-in API description.
const decimal = z.string().regex(/^[0-9]+$/), positiveDecimal = z.string().regex(/^[1-9][0-9]*$/);
const timestampString = z.string().min(1); // Existing SQL text timestamps are not uniformly RFC 3339.
const actorResponse = z.object({ uid: z.string(), username: z.string().optional(), role: z.enum(roleNames), subset: z.string().nullable(), status: z.enum(['active', 'suspended', 'deleted']) }).strict();
const accountResponse = actorResponse.required({ username: true }).extend({ createdAt: timestampString, createdBy: z.string().nullable(),
  lastLoginAt: timestampString.nullable(), failedAttempts: z.number().int().min(0), lockedUntil: timestampString.nullable() }).strict();
const postResponse = z.object({ uid: z.string(), creatorUid: z.string(), module: z.string(), revision: positiveDecimal,
  createdAt: timestampString, updatedAt: timestampString, deletedAt: timestampString.nullable(), data: z.union([z.number().int(), z.string(), z.null()]),
  storageKey: z.string().nullable(), dataType: httpPost.shape.dataType, mimeType: z.string().nullable(), visibility: httpPost.shape.visibility }).strict();
const moduleResponse = z.object({ id: z.string(), name: z.string(), route: z.string(), dataTypes: z.array(httpPost.shape.dataType),
  maximumBytes: z.number().int().min(0), display: z.object({ label: z.string().optional(), description: z.string().optional() }).strict().optional(),
  actions: z.array(z.enum(ACTIONS)), publicRead: z.boolean() }).strict();
const versionResponse = z.object({ id: positiveDecimal, postUid: z.string(), actorUid: z.string(), createdAt: timestampString,
  snapshot: postResponse, storageKey: z.string().nullable() }).strict();
const cleanupManifestResponse = z.object({ installationId: z.string().uuid(), authorityEpoch: positiveDecimal, managementAudience: z.string().nullable(),
  sessionId: z.string().nullable(), maximumRows: z.number().int().positive(), actor: z.string(), expires: z.number().int(),
  posts: z.array(z.object({ uid: z.string(), revision: positiveDecimal, versions: z.array(positiveDecimal) }).strict()),
  versions: z.array(z.object({ id: positiveDecimal, postUid: z.string(), revision: positiveDecimal }).strict()) }).strict();
const auditResponse = z.object({ id: positiveDecimal, actor_uid: z.string().nullable(), action: z.string(), module: z.string().nullable(),
  target_uid: z.string().nullable(), timestamp: timestampString, outcome: z.enum(['success', 'denied', 'error']), session_id: z.string().nullable(),
  ip: z.string().nullable(), event_class: z.enum(['mandatory', 'limitable']), event_kind: z.string(), source_role: z.string(), operator_ref: z.string().nullable() }).strict();
export const publicApiSchemas = {
  csrf: z.object({ data: z.object({ csrfToken: z.string() }).strict() }).strict(),
  session: z.object({ data: z.object({ actor: actorResponse.nullable(), csrfToken: z.string().nullable(), idleExpiresAt: timestampString.optional(),
    absoluteExpiresAt: timestampString.optional(), token: z.string().optional(), installationId: z.string().optional(), audience: z.string().optional(),
    gatewayProfile: z.enum(['direct', 'cloudflare']).nullable().optional(), contractVersion: z.string().optional() }).strict() }).strict(),
  logout: z.object({ data: z.object({ loggedOut: z.literal(true) }).strict() }).strict(),
  account: z.object({ data: accountResponse }).strict(), accounts: z.object({ data: z.array(accountResponse) }).strict(),
  modules: z.object({ data: z.array(moduleResponse) }).strict(),
  page: z.object({ data: z.union([z.object({ screen: z.literal('overwatch-login') }).strict(), z.object({ screen: z.literal('module'), id: z.string() }).strict()]) }).strict(),
  post: z.object({ data: postResponse }).strict(), posts: z.object({ data: z.object({ posts: z.array(postResponse), total: z.number().int().min(0) }).strict() }).strict(),
  versions: z.object({ data: z.array(versionResponse) }).strict(),
  download: z.object({ data: z.object({ url: z.string().url() }).strict() }).strict(),
  upload: z.object({ data: z.object({ id: z.string(), reservedBytes: decimal, capability: z.object({ url: z.string().url(), expiresAt: timestampString,
    method: z.literal('PUT'), headers: z.record(z.string(), z.string()) }).strict() }).strict() }).strict(),
  overwatchModules: z.object({ data: z.array(z.object({ id: z.string(), name: z.string(), route: z.string(), available: z.boolean() }).strict()) }).strict(),
  logs: z.object({ data: z.array(auditResponse) }).strict(),
  storage: z.object({ data: z.object({ chargedBytes: decimal, unreconciled: decimal, pending: decimal, failed: decimal }).strict() }).strict(),
  cleanup: z.object({ data: z.object({ posts: z.array(z.object({ uid: z.string(), revision: positiveDecimal }).strict()),
    versions: z.array(z.object({ id: positiveDecimal, postUid: z.string() }).strict()) }).strict() }).strict(),
  cleanupPreview: z.object({ data: z.object({ manifest: cleanupManifestResponse, confirmation: z.string() }).strict() }).strict(),
  cleanupConfirm: z.object({ data: z.object({ posts: z.number().int().min(0), versions: z.number().int().min(0) }).strict() }).strict(),
  error: z.object({ error: z.object({ code: z.string(), message: z.string(), reason: z.string().optional(), expectedRevision: positiveDecimal.optional(),
    actualRevision: positiveDecimal.optional(), requestId: z.string().optional() }).strict() }).strict(),
};
export function publicApiDescription(): Record<string, unknown> {
  return Object.fromEntries(Object.entries(publicApiSchemas).map(function describe([name, schema]): [string, unknown] {
    return [name, z.toJSONSchema(schema, { target: 'draft-2020-12' })];
  }));
}
export function publicApiRequestDescription(): Record<string, unknown> {
  const login = z.object({ username: z.string().min(1).max(256), password: z.string(), secret: z.string().optional(), totp: z.string().optional() }).strict();
  return Object.fromEntries(Object.entries({ ...httpInputs, accountCreate: createAccount, accountUpdate: updateAccount, login }).map(function describe([name, schema]): [string, unknown] {
    return [name, z.toJSONSchema(schema, { target: 'draft-2020-12' })];
  }));
}
