# Architecture

Developer entry config assembles adapter selections, roles, permissions, UID settings, sessions, logging and limits.
Call `validateConfig` from the Zod boundary before wiring adapters. Built-in configuration validation enforces
mandatory runtime defaults; developers can deliberately change those rules and SQL in a fork.
Client-specific switches remain editable.
Role grants and admin subsets are validated, including wildcard coverage and delegation limits.

Core UID functions use Web Crypto and Intl plus an injected counter and date. Library code
is confined to `core/lib/`; postgres.js is confined to its database adapter. The Supabase
adapter delegates to ordinary Postgres rather than using Supabase Auth or a Supabase SDK.

Public TypeScript contracts are exported from their owning core modules; configuration
shapes derive from the Zod boundary, with typed hook callbacks and partial limits overrides.
Raw SQL row types describe the query projection; they do not replace runtime validation or
database constraints. TypeScript tests and host scripts use these same contracts; intentionally
malformed test inputs cross validation boundaries through explicit assertions.

The database adapter exposes `execute(sql, parameters)`, `transaction(callback)`,
`nextCounter(name): Promise<bigint>`, and `close()`. A transaction callback receives
parameterized SQL access, a Drizzle database and nextCounter bound to that same connection. Runtime
schema selection uses `SET LOCAL` inside each transaction, never session state that could
leak through a transaction pooler. Close adapters when their host lifecycle ends; do not
create a fresh pool for every invocation on a warm serverless instance.

Ten application tables represent accounts, modules, posts, versions, sessions, logs,
counters, storage-object lifecycle records, coarse rate windows and Overwatch policy.
`_dovetail_migrations` is an internal migration ledger, not a domain table.
The migration runner checks hashes against history and uses a transaction-level advisory
lock on the direct connection. Its entire migration batch is transactional. Edit unapplied
migrations only; add new files once a migration has been deployed.
Repository attributes keep text at LF line endings so migration hashes agree across hosts.

Role and status are explicit account columns. Username uniqueness survives soft deletion.
The IT seat cannot be deleted, demoted, suspended, soft-deleted, reidentified, or bypassed
with TRUNCATE. Its credentials and username remain editable for host-side recovery/transfer.
An empty database has zero IT accounts until the host-only Phase 5 bootstrap command. Subsequent account creation
requires creator provenance; the account service enforces hierarchy and delegation limits.

Posts store inline JSON values or logical storage keys, plus explicit type/visibility fields.
Version snapshots are separate rows; post purging can cascade to versions. Logs deliberately
have no foreign keys to actors, targets, modules, or sessions, preserving traces after cleanup
and allowing ephemeral guests and failed authentication without account records.

Module files are authoritative in Phase 4; the modules table holds their discovered
metadata/config snapshot. UID column types support future strategies, but those strategies
are not implemented. Phase 5 adds the injected HTTP layer and separate React client; backend session and registry
behavior stays in its existing services.

Post listing checks session requirements once per nonempty list and bulk-loads current
creator accounts inside its transaction, then applies the existing per-post policy engine.
No authority is cached between calls. This bounds SQL-call count while retaining O(N)
post loading/filtering and the existing pagination, totals and IT audit behavior.

## Repository map

The repository supplies a runnable native application at Phase 5. Importing server/app.ts,
server/start.ts or configuration opens no listener, pool or migration. Explicit startup assembles
shared adapters and trusted module definitions. Every request constructs its own logger/services.

```text
dovetail.config.ts       Developer composition and adapter selections
config/                 roles, permissions, uid, session, logging, limits, http
core/
  accounts/ auth/       Account services, password facade and atomic login
  rate-limits/          Durable admission and bounded expired-window pruning
  rbac/                 Pure policy evaluator, guards and stable reason codes
  session/              Manager, token/cookie helpers, database store
  logging/              Logger, post-commit hooks, Request/session bridge
  uid/                  Counter contract, account/guest/post generators, strategy stubs
  modules/              ModuleDefinition and validated ModuleRegistry
  posts/                Authority checks, content validation, post/version service
  storage/              Upload lifecycle/accounting and signed IT cleanup
  lib/ errors/          External/runtime boundaries, contracts, shared errors
  portability/          Deferred export/import/verify contracts and stubs
adapters/
  database/             postgres.js adapter, Supabase delegate, SQLite stub
  storage/              StorageAdapter, private disk/Supabase implementations, S3 stub
  hosting/bun-server/   Socket-derived IP, fetch listener and built client assets
  contract-tests/       Shared database assertions used in both SQL tiers
server/                 Hono composition, routes and transport middleware
client/                 Vite/React shell and reusable views; plain CSS
modules/                Trusted module.config.ts plus separate client/module.tsx
e2e/                    Disposable headless browser fixtures (explicit command)
db/schema/              Drizzle schema
db/migrations/         Numbered SQL, snapshots and journal
scripts/                Migrations, owner/recovery, retention/storage maintenance, verification
tests/                  unit, embedded, postgres, helpers and policy vectors
.github/workflows/      Required typecheck, test tiers and Node import checks
```

Developer-owned `modules/<id>/module.config.ts` files include five starter modules; root
_template is excluded from discovery and client registration. Private disk data and ignored recovery receipts are not application modules.

## Configuration and extension points

| File | What developers change | Current enforcement |
| --- | --- | --- |
| `config/roles.config.ts` | Password/lockout policy, admin peer control, slots and restricting subsets | Startup validation and account/policy/password services; login lockout and replay state are transactional |
| `config/permissions.config.ts` | Role/module action grants, member cross-viewing and cleanup scope | Policy and account/post/cleanup services |
| `config/uid.config.ts` | Codes, widths, timezone and implemented strategy | UID generation; committed identities never rewritten automatically |
| `config/session.config.ts` | Lifetimes, cookies, touch window | Session manager and request bridge |
| `config/logging.config.ts` | Post-commit observers and failure reporting | Logger and post-commit hook runner |
| `config/limits.config.ts` | Free/standard/unbounded volume defaults and overrides | Log policies, guest cap/cleanup, database reporting, upload quotas/cleanup; durable request/event windows enforced; history depth stays a manual target |
| `config/http.config.ts` | Body/deadline, login challenge, request/hash concurrency, exact IT IP allowlist | Startup validation and HTTP/auth services |
| `dovetail.config.ts` | Compose the above and select infrastructure | Validated input; host code must construct/inject the chosen adapters |

### Runtime defaults and limits

The free profile starts at a 400 MiB database soft budget, 400 MiB storage quota, 10 MiB per
file, 5,000 live guest sessions, 10% guest-visit sampling and 30-day guest retention. These
are editable starting values, not provider quota guarantees. Soft-budget exceedance reports
action needed without blocking writes; storage exhaustion blocks new reservations, while
reads, text changes and retained-file restoration continue. History depth (free 20/standard
100) is a reviewed cleanup target with no automatic pruning.

Normal login defaults to 10/IP and 5/account per 15 minutes; IT uses 5/IP and 5/account.
Both remain on the unbounded profile. Guest creation allows 10/IP/minute on free, 60 on
standard; capacity/throttling can yield anonymous context only for explicit public GET/HEAD.
Invalid supplied credentials still fail closed. Mandatory audits retain indefinitely;
ordinary password failures default to 100% sampling/180 days and session failures are silent.
Use the existing owner-only, bounded [retention](LOG-RETENTION.md) and
[storage maintenance](DATABASE.md#phase-4-private-storage-and-migration-0005) procedures.

`http.maximumConcurrentRequests` optionally bounds simultaneous requests in one `createApp`
instance. The default is `null` (disabled); choose a positive integer after measuring the
deployment. Saturated instances immediately return `503 TEMPORARILY_UNAVAILABLE` with
`Retry-After: 1` and private/no-store caching, before the application's access verification,
request services, database admission or diagnostics. Hosting adapters may perform their own
admission before calling the application. Secure headers still apply. Rejected work has no domain
mutation or mandatory mutation audit. Admitted requests retain their slot through downstream
middleware, error handling and audits; an aborted request signal does not release it while
work continues. Response-body streaming after the fetch response resolves is outside this
bound. Separate application instances/processes have independent capacity, and static assets
served directly by a hosting adapter bypass this guard. Existing database-backed rate limits
and password-hash concurrency protections remain independent.

Sessions store SHA-256 token digests. Default cookies are `__Host-dovetail_session`, Secure,
HttpOnly, SameSite=Lax, Path=/, with no Domain; touches default to 60 seconds and cookie
renewal cannot extend absolute expiry. Header transport is explicit. `session.store` currently
accepts only database: replacing persistence requires coordinated manager/query/schema work,
not an injected store switch. Validation also fixes CSRF, Argon2id and mandatory logging rules;
developers can deliberately change these contracts in code/SQL. Local cookie setup is in
[hosting](HOSTING.md#native-development-and-production).

Public contracts stay with their owners, rather than in a second parallel interface tree:

| Contract | Owner |
| --- | --- |
| Database, DatabaseTransaction, SqlExecutor, DatabaseAdapter/Options | `core/lib/db.ts` |
| CounterStore, CounterName | `core/uid/counter.ts` |
| PolicyInput/PolicyDecision and reason-code union | `core/rbac/policy-engine.ts`, `core/rbac/reason-codes.ts` |
| Account model/service, session manager/store, logger/hooks | Respective `core/accounts/`, `core/session/`, `core/logging/` modules |
| ModuleDefinition, ModuleRegistry | `core/modules/registry.ts` |
| Post, PostInput, PostVersion, ActorContext, ConflictResult | `core/posts/post.service.ts` (input/context re-exported from their owning helpers) |
| StorageAdapter, UploadCapability, StorageMetadata | `adapters/storage/storage.interface.ts` |
| UploadIntent/Record/Service, StorageReport/CleanupResult, CleanupSelection/Manifest | `core/storage/uploads.ts`, `core/storage/cleanup.ts` |
| Validated configuration shapes and shared errors | `core/lib/validate.ts`, `core/errors/index.ts` |

An HTTP handler validates credentials through the session bridge, builds trusted actor
context and calls services. It must reject invalid supplied credentials before considering
anonymous public access. Services reload authority; no client role, storage key or raw SQL is
accepted as permission. Database and storage adapters are injected independently.

## Developer-owned adapter checklist

The chassis exposes existing contracts and explicit composition points, not automatic provider
registration. SQLite, S3, Lambda and alternative UID schemes are optional developer implementations;
their presence as a stub or a config name does not promise support. Keep unsupported paths
fail-fast until their implementation and verification are complete.

### Database

- Implement the PostgreSQL-oriented DatabaseAdapter and DatabaseTransaction contracts in
  [core/lib/db.ts](../core/lib/db.ts), including parameterized execution, transaction-bound
  CounterStore allocation and close(). DatabaseOrm also exposes PostgreSQL Drizzle types;
  this is not a database-neutral SQL interface. Supabase delegates to the Postgres driver.
- Wire a replacement through ServerDependencies.database in [server/factory.ts](../server/factory.ts)
  or compose the injected [createApp](../server/app.ts) directly. The current factory requires
  DATABASE_URL and defaults to createPostgresAdapter; adapters.database is not a dynamic loader.
- For another engine, deliberately adapt SQL, schema definitions, migrations, locking, atomic
  counters, privilege/RLS protection and maintenance/owner diagnostics. PGlite is embedded
  Postgres for tests, not evidence that SQLite implements those guarantees. Add migrations
  rather than rewriting already-applied history.
- Keep owner credentials separate from runtime access; retain rollback and audit guarantees.
  Close pools on shutdown and reuse them on warm instances. Verify the relevant shared
  [database contracts](../adapters/contract-tests/) plus independent-connection concurrency,
  persistence, privilege and recovery cases on the actual engine.

### Storage

- Implement StorageAdapter, UploadCapability and StorageMetadata in
  [the existing storage contract](../adapters/storage/storage.interface.ts). UploadCapability
  currently describes PUT with headers and expiry. maximumUploadBytes must establish an
  enforced finite upload ceiling; client-side validation alone does not satisfy it.
- Wire the adapter through ServerDependencies.storage or inject it into createApp. The factory's
  built-in choices are local and supabase, with DOVETAIL_STORAGE_ADAPTER overriding the entry
  config. Its Vercel path currently requires supabase even when a storage dependency is injected.
  Any other provider needs a reviewed composition change, including its storageOrigin/CSP wiring.
- Preserve bounded reads, immutable/create-only publication, actual capability expiry, staging
  and final-copy reservations, and charges until confirmed physical deletion. Providers with
  different upload semantics require an explicit contract/client extension; do not hide the
  difference behind the PUT shape or silently substitute an adapter.
- Verify upload, copy, download and deletion on the provider, including lost responses, replay,
  quota contention and failure recovery. Use the existing storage cases in
  [posts.contract.ts](../adapters/contract-tests/posts.contract.ts) and
  [unit tests](../tests/unit/) as starting points, not certification of a new provider.

### Hosting

- Wrap the injected application's standard Request/Response fetch interface. Reuse createServer
  where its native/vercel assumptions apply, or compose createApp explicitly. ServerFactoryOptions.host
  currently accepts only native and vercel; adapters.hosting is not a host plugin registry.
- Define the platform's trusted client-IP source, explicit canonical origin, cookie/CSRF behavior,
  static assets and application-shell routing. Preserve security headers and body limits;
  validate private-storage durability and runtime packaging, including Node's Argon2 backend.
- Keep imports inert, reuse warm-instance initialization, clean up failed initialization and
  close resources on shutdown. Builds and requests must not migrate, seed or bootstrap.
  Do not copy Vercel's trusted-header rule into an unrelated host.
- Start from the existing [Bun](../adapters/hosting/bun-server/adapter.ts) and
  [Vercel](../adapters/hosting/vercel/adapter.ts) adapters, [hosting guide](HOSTING.md),
  hosting unit checks and browser acceptance. Test actual platform routing, credentials and
  packaging separately from local imports. A Lambda host can retain the existing DB/storage.

UID strategy replacement also affects public-ID validation and stored references; follow
[the UID checklist](UID-SYSTEM.md#developer-owned-uid-strategies) before changing identity formats.
No additional provider, generic registry or alternate strategy is implemented by this guidance.

## Phase 2 interfaces and policy

`createAccountService({ database, config, now })` exposes:
`create(actorUid, input, context)`, `get(actorUid, uid, context)`,
`list(actorUid, { includeDeleted }, context)`, `update(actorUid, uid, input, context)`
and `delete(actorUid, uid, context)`. Context has nullable `sessionId` and `ip`.
Actor/target roles are loaded from the database. Results omit passwords/hashes; public date
fields are Date objects on both drivers. Deleted accounts keep their rows and usernames.

Account updates accept optional `expected: {role, subset, status}` and reject a mismatching
security-state snapshot with a conflict. Browser editors send only changed fields and include
that snapshot when changing role, subset or status, so an unrelated edit preserves a concurrent
suspension. Direct callers can retain deliberate unconditional updates by omitting `expected`.

Role grants are `permissions.grants[role][moduleId] = ['view', 'create', 'update', 'delete']`.
Omitted role entries and empty grant maps/action arrays are valid. An explicitly undefined
role entry is rejected at startup with its full configuration path; omit it or use `{}`.
Subsets are `roles.subsets[id] = { grants: { moduleId: action[] } }`.
The reserved `accounts` resource covers account management. No user-editable grants are stored.
An exact module entry replaces `*`, including an empty array. Subsets intersect admin grants;
validation rejects any excess, including a subset wildcard escaping an exact role denial.
Module member settings are `permissions.modules[id].membersViewOtherMembers`.

`evaluatePolicy(input, config)` returns `{ allowed, reason }`; `authorize` throws an
AuthorizationError with that reason. Input is `{ actor, action, module, resource?, creator?,
proposed? }`. Resource is a trusted account with `kind: 'account'`, or a trusted post with
`kind: 'post', uid, module, creatorUid, visibility`. Member cross-viewing requires a trusted
creator with matching UID and current role. Do not construct these records from client claims.

IT can read everything. **An admin's module view grant permits every post visibility in that
module.** Protected IT-account operations still fail. Members require a view grant for their
own posts, and update/delete grants plus ownership. Other members' posts require the global/
module cross-view switch, a matching creator identity with current member role and permitted visibility.
View-only actors never mutate. UIDs stay immutable; historical prefixes and configured UID codes
do not affect authorization. Current roles and configured grants determine access.

These fixed codes live only in `core/rbac/reason-codes.ts`:

| Code | Meaning |
| --- | --- |
| ALLOW_IT | Active IT override, after resource/protected-seat checks |
| ALLOW_GRANT | Explicit grant plus applicable constraints |
| ALLOW_OWNER | Grant and ownership permit the action |
| DENY_INVALID_ACTOR | Missing UID or unknown role |
| DENY_INACTIVE_ACTOR | Account is not active |
| DENY_UNKNOWN_ACTION | Action is outside view/create/update/delete |
| DENY_INVALID_RESOURCE | Missing, malformed or mismatched resource |
| DENY_PROTECTED_IT | Non-IT access to IT, a new IT seat, or forbidden IT mutation |
| DENY_MISSING_GRANT | Role/subset grant is absent |
| DENY_OWNERSHIP | Member attempts another creator's mutation |
| DENY_VISIBILITY | Post visibility forbids this reader |
| DENY_MEMBER_SCOPE | Cross-view switch, creator identity or current member role check fails |
| DENY_READ_ONLY | View-only actor attempts a mutation |
| DENY_ADMIN_PEER_DISABLED | Admin-management switch forbids peer administration |
| DENY_HIERARCHY | Non-admin/non-IT actor attempts account management |
| DENY_DELEGATION | Existing/proposed peer permissions exceed the actor's |

JSON vectors in `tests/vectors/policy.json` have a shared config, full input per case, optional
per-section config overrides, and exact expected decisions. Overrides replace map fields;
they do not implicitly merge grants. Configuration/input checks precede the override; subsequent
order is IT, grant, ownership and visibility. Service errors separately identify invalid input,
username conflicts, missing accounts, password backend errors and admin slot limits.

Account mutations take one schema-scoped transaction advisory lock, then reload actor/target
state. This deliberately serializes infrequent account administration, including hashing.
Active/suspended admins occupy slots; deleted admins do not. Both an existing admin peer and
its proposed permissions must fit the actor's grants, preventing higher-privilege password resets.

Successful mutations append the existing log fields: actor UID, action (created/updated/deleted),
module accounts, target UID, outcome success, nullable session ID/IP and database timestamp.
IT reads append viewed events. Selected authorization denials append the attempted action with denied
outcome in a separate transaction after rollback; limitable policy can filter ordinary denials. Audit failure surfaces; credentials are absent.
Password/role/subset/status changes revoke existing session rows in the mutation transaction.
Phase 3 now supplies session validation and the shared logger; policy never uses session-cached grants.

## Phase 3 interfaces

createSessionManager({database,config,logger?,now?}) exposes issueGuest(context),
issueAuthenticated({accountUid,verifiedPasswordHash,channel,replaceToken?,context?}),
validate(token,context), revoke(token,context) and internal revokeAll(accountUid,context).
Issuance returns {kind:'session',actor,session,token}; capacity can return
{kind:'anonymous',actor:null,session:null}. Raw tokens are server-side transport output,
never database/log IDs or public account data. Authentication snapshots and revokeAll
are trusted internal calls; HTTP routes never accept caller-supplied authority claims.
Normal issuance rejects IT; overwatch accepts only active IT after password, secret and DB-clock TOTP verification.

createSessionBridge({sessions,config,secret,mode?,origin?}) returns an async resolver taking
a standard Request and {publicAccess?,clientIp?}. Its actor/context/cookie/CSRF results are
internal handler inputs, not an object to serialize wholesale. Anonymous fallback is only
for explicit public GET/HEAD. Header-only bearer transport needs no cookie CSRF secret.
Cookie-mode setup validates SESSION_SECRET; unsafe authenticated requests require X-CSRF-Token.
Login uses independent pre-authentication CSRF without a guest-session prerequisite.

createLogger({database,config,random?,report?}) exposes transaction(operation),
append(tx,event) and record(event). The transaction callback adds tx.audit(event), which
collects events for post-commit hooks. Standalone append writes in the supplied transaction;
use the transaction wrapper for hook dispatch. Event inputs contain kind, trusted actorRole,
actorUid, action, module, targetUid, outcome, sessionId and ip; clients cannot set class.
Unknown fields/actions are rejected. Rows additionally store event_class/event_kind.

Fresh validation is one non-locking joined statement; due touches alone use ordered account/
session locks and current state/time after waiting. The statement snapshot can precede a
concurrent commit, so sensitive mutation services retain their own authoritative checks.

## Provider-role privilege boundary

Migration 0004 makes newly created relations/routines private by changing the creating
migration owner's defaults, without moving tables or changing application policy. Its
PUBLIC routine EXECUTE revoke is owner-wide, because schema-local defaults cannot remove
that global privilege. Other global exposure fails rather than broadening the approved change.
Inventory revokes repair known table, sequence, routine and column grants on every migration
invocation; independent catalog tests discover all fixture objects and effective/inherited
provider privileges, including the ledger and objects omitted from the repair inventory.
Default drift and ownership mismatches abort the migration transaction. Runtime permissions
and the ten application-table RLS policies remain independent layers through migration 0013.
The installation policy is runtime-readable only; owner mode changes fence IT SQL/session
authority through a shared/exclusive transaction lock. Public and head roles have separate
RLS duties in wireless mode. See [deployment boundaries](OVERWATCH-DEPLOYMENT.md), including
the Supabase service-role object-grant audit independent of RLS. Data API remains unused and should
be disabled; provider-managed objects and other creators' defaults remain outside the boundary.
See DATABASE.md for the owner-wide tradeoff and exact operator-run hosted audit SQL.

## Developer authority

Code/SQL owner authority is above the IT dashboard, configured admins and progressively
restricted roles. Dovetail guards prevent ordinary unauthorized operations; their owner can
deliberately change them through new migrations or transactional maintenance. IT is an
application identity, not a database-owner credential. The dashboard supplies tailored account/post/log/cleanup controls.
Host-only IT reset, secret rotation and same-UID handover are implemented; use the
[generation-aware IT runbook](IT-OPERATIONS.md), including coordinated deployment activation.
Supabase's provider-managed superuser boundary is outside Dovetail.

Host administration validates cleanup authority before provisioning commits. All fixture role
creation uses the persistent administrator, with ADMIN/SET verified and INHERIT disabled.
Ignored name/OID receipts make interrupted work recoverable without silently adopting existing
roles. Recovery checks ownership/dependencies and uses RESTRICT, preserving unrelated objects.
No application interface or normal policy behavior changes.

## Phase 4 transaction and storage boundaries

`createModuleRegistry` consumes validated trusted definitions; `discoverModules` is the filesystem/Node boundary. Explicit `synchronize` writes serializable metadata only. Ingestion callbacks must be deterministic trusted transformations: do not perform network work or mutate grants. Exact module restrictions intersect central grants; session restrictions apply in addition to the stored global deadlines. IT permission override does not bypass payload, revision or file safety checks.

`createPostService` reloads actors and creators, keeps identity immutable, checks decimal-string revisions and snapshots the previous post inside the same transaction as mutation and mandatory audit. Account rows use shared locks for mutations, so a committed role/status change is rechecked. Lists filter authorization before pagination and totals. History inspection/restoration needs current view plus update authority; restore validates against the current module definition.

`StorageAdapter` is independent of database selection. `createUploadService.prepare` checks authority, establishes an enforced provider ceiling, then uses a schema-scoped storage reservation lock to charge both possible copies. No Storage API call holds a database lock. Completion claims a five-minute lease with a fencing token, verifies actual bytes/MIME/SHA-256, creates an immutable final object, verifies the copy and rechecks actor/revision when attaching. A failure leaves visible charged metadata for retry or cleanup; final keys are never reused.

`storage_objects` deduplicates all live/history references to a physical final object. SQL purge and deletion-state changes commit with mandatory audits. Physical deletions happen later and charges remain until acknowledgment. A staging-only cleanup never clears a concurrent final-deletion obligation. Bounded cleanup uses leases and `SKIP LOCKED`; host operators invoke it explicitly. Provider copy/read calls must remain bounded below the lease duration. A host crash during ambiguous remote I/O still requires reviewing the lifecycle error/receipt and provider objects; there is no cross-system atomic transaction.

IT cleanup confirmations use a separate HMAC domain from CSRF/disk capabilities. They bind the actor, exact post revisions and version IDs for five minutes. Missing/stale targets invalidate the selection; replay cannot expand it. Counts include deleted posts/versions, audit inserts and potential file-state writes. Retention depth does not cap edits. Code/owner SQL retains full schema and recovery control; web/runtime roles retain restricted grants.


## Phase 5 composition and transactions

createApp(AppOptions) exposes standard fetch handling with injected Database, ModuleRegistry,
StorageAdapter, validated config, private secrets and canonical origin. Importing it is inert.
HostingContext supplies only trusted clientIp. The Bun adapter obtains it from requestIP;
forwarded headers are ignored. Future hosting adapters must define their platform trust rules.
The application pool, registry, password-work gate and limiter are shared; logger observers,
audit context, account/post/upload/cleanup services are request-scoped. Owner tools are never
reachable through routes. The browser imports public contracts with import type only.

AuthenticationService.login and LoginInput/LoginContext are named core contracts. Password
verification and optional replacement hashing occur outside ACCOUNT_LOCK. The final transaction
acquires it, reloads the account/hash/status/lockout state and DB clock, checks IT TOTP/replay,
updates bookkeeping, invokes transaction-bound session issuance and appends audits. Any failure
rolls back the state/session/audit together. Representation-only rehash bypasses the current
minimum length for an already verified password and leaves other sessions intact. Actual
password changes continue to revoke sessions. Session issuance rotates the supplied prior token.

Normal sign-in rejects IT without changing its lockout state. The separate private IT endpoint
requires password, independent login secret, six-digit SHA-1 TOTP (30 seconds, \u00B11 step), optional
exact normalized IP allowlist, and a strictly increasing last accepted step. No seed or hidden
path is returned in public module descriptors. Failed credentials are generic. Two concurrent
password jobs per instance are admitted by default; excess returns 503 without an unbounded queue.

Cookie login has its own signed five-minute nonce-cookie/origin/purpose challenge. Unsafe
cookie requests also require consistent same-origin Origin/Fetch Metadata plus session CSRF.
Bearer transport is explicit and rejects cookies/mixed/duplicate credentials. Cookies are renewed
from stored deadlines; validation stays non-locking unless a touch is due. Its established
READ COMMITTED tradeoff and 60-second touch window remain unchanged.

RateLimiter.consume(tx,scope,key,rule) and check(...) return allowed/retryAfter. A domain-separated
HMAC hides raw IP/account keys; one SQL upsert per applicable coarse window performs admission.
This is not one row per request. Mandatory audits bypass event caps. Password failures remain
100% sampled when admitted. Guest throttling follows anonymous/deny policy and never prevents
pre-auth CSRF or login. Database failures fail admission closed. Missing IP shares an unknown
bucket. Bounded opportunistic expired-window cleanup has no per-request audit; explicit host
cleanup is preview-first and records mandatory maintenance. Host firewalls remain the first layer.

The React/Vite shell uses React Router 7, registry descriptors and client-only module bindings.
Server definitions, ingestion and credentials never enter the browser dependency graph. The
news view renders strings as text and documents as authorized downloads; IT/admin share reusable
account/post/history components, with final authority enforced on the server. UI grant hints are
presentation only. Cleanup previews bind exact targets and require deliberate confirmation.

## Phase 6 hosting and IT authority

server/factory.ts owns explicit shared infrastructure; native and Vercel hosts reuse the same injected
Hono app and request-scoped services. Vercel uses a build-time server-only module manifest and warm
initialization promise. No request/build/cold start performs provisioning, migrations or seeding.
IT credentials have a private generation/binding checked at authoritative login. Owner recovery preserves
UID/provenance and commits revocations/audits atomically; operator environment activation remains manual.
Code/SQL remains above IT dashboard authority. See HOSTING.md, IT-OPERATIONS.md and MIGRATIONS.md.

Overwatch placement is owner-controlled: `local` integrates the protected dashboard with
the site, `headless` disables all application IT authority, and `wireless` splits public
site and management head. Wireless reuses the same services/database through separate
restricted SQL roles and session secrets; the site has no IT factors. The head selects
the policy's explicit `direct` or `cloudflare` gateway profile. Both retain IT MFA; Cloudflare
adds independently verified operator admission and origin proof. Session authority binds
installation, audience, epoch and profile, with fresh transactional checks across cutover.
Owner mode changes revoke IT sessions atomically with mandatory audit; active head/profile
replacement requires a new SQL role and audience. See [deployment](OVERWATCH-DEPLOYMENT.md)
and the [API/security contract](OVERWATCH-API-SECURITY.md).

## Domain modules and diagnostics

Modules may omit dataTypes and maximumBytes; those modules use their own domain tables and
services. Existing content definitions retain the post/version/upload contracts. The private
scaffold includes a client view and a server registrar; add trusted registrars explicitly in
modules/server.ts. Runtime routes mount under /api/modules/<id>. Authentication/CSRF middleware
runs before module handlers; the registrar records successful IT requests and configured
ordinary reads/permission denials. Service mutation audits remain transaction-bound. The shared authorizeModule transaction helper reloads current
account/session authority and intersects central grants, admin subsets and module restrictions.
Module services must additionally enforce record ownership, business scope and state rules.
Use logger.transaction and module_mutation for atomic domain changes and mandatory audits.
Overwatch renders each domain module's client view for inspection; content modules retain their
post inspector. See [module authoring](ADD-MODULE.md) and tests/embedded/modules.test.ts.

The four roles and mandatory audit rules are internal guarantees, not editable config flags.
Remove roles.hierarchy, logging.postActions/authenticationEvents/retentionDays and
limits.overrides.logging.mandatory from older configuration files. Unknown fields fail closed.
Ordinary logging kinds still have configurable volume and retention limits.

Migration 0008 adds module_mutation/application_error event kinds and the error outcome without
rewriting old records or changing runtime database privileges. Unexpected server failures get
a generated request reference, a fixed classification and the HTTP method. Logs store that
reference in target_uid and a trusted module ID when available. No exception message, stack,
URL/query, request body or credentials are persisted. The client displays the reference; IT
can find it in Overwatch's log. Diagnostic insertion uses its own transaction and bypasses
post-commit observers, preserving the original failure if reporting fails. A sanitized host
fallback contains the same reference and fixed context. Mandatory mutation audits remain atomic.
