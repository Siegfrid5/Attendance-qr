# Approved specification decisions

Current Overwatch placement/profile decisions are recorded in the
[API/security contract](OVERWATCH-API-SECURITY.md) and
[completed optional-gateway plan](OVERWATCH-OPTIONAL-GATEWAY-PLAN.md): local, headless and
wireless are developer-controlled; wireless supports explicit direct or Cloudflare access,
one protected IT seat, separate restricted runtime credentials and scoped sessions. The
[hosted record](OVERWATCH-HOSTED-VERIFICATION.md) distinguishes the disposable direct pass
from remaining provider/Cloudflare gates. Phase checkpoints below retain their original scope.

The supplied `spider framework.md` is the design specification referred to as CHASSIS.md
in the pasted prompt. The project is named Dovetail throughout source and documentation.
The tables and phase notes record decisions at the time of approval; later approved refinements
supersede earlier deferred-status/allocation notes. Current behavior is described in README.md,
ARCHITECTURE.md and ADD-MODULE.md; this document preserves the decision trail.

| Specification location | Decision / exact difference | Implementation |
| --- | --- | --- |
| §3, accounts are a kind of post | Interpret as account-management presentation; no duplicate account-post record or inherited post cleanup. | Separate accounts/posts schema. |
| §3 and §5, visibility | Give the previously unnamed visibility field three values: `owner`, `members`, `module`. Policy enforcement still follows module grants/IT override in later phases. | Posts visibility constraint. |
| §5, exactly one IT account | A unique index enforces at most one; database guards additionally prevent deletion, demotion, deactivation, UID change, and truncation. Zero exists before the host-only Phase 5 bootstrap. | Schema and foundation-guards migration. |
| §5, IT UID is the root | Creation provenance through `created_by`, not a literal prefix. Initial IT has no creator; service-level hierarchy checks arrive in Phase 2. | Account creator column/FK; UID formatter retains §7 examples. |
| §7, guest numbering unspecified | Guest identities use their own persistent atomic counter, not the persisted-account counter; no guest account rows. | `guest` counter and UID generator. |
| §7, view-only random component | Follow-up approval reserves 0000–4999 for persisted view-only accounts and 5000–9999 for anonymous guests. This prevents collisions between separate counters without changing the documented UID shape. | UID generator and collision/boundary tests. |
| §7, post counter scope unspecified | One global post counter, minimum six digits with width growth. | `post` counter and post UID helper. |
| §7, date timezone unspecified | UTC default, configurable with an Intl/IANA timezone. | UID config and formatter. |
| §7, counter gaps unspecified | Committed allocation is separate from account insertion, so failed inserts may leave permanent gaps. Never recycle or derive a value from remaining rows. | Counter adapter. |
| §8, append-only plus retention | Indefinite default; privileged host maintenance may temporarily disable only the deletion guard inside a bounded transaction. No app role can do so. | Log guards/privileges and retention documentation. |
| §9–10, numerical defaults unspecified | Password minimum 12; five failures lock for 15 minutes. Idle/absolute: IT 15m/1h, admin 30m/8h, member 1h/24h, view-only 30m/8h. | Editable role/session configs; behavior later. |
| §1 and §12, Postgres driver unspecified | postgres.js replaces a Bun-only SQL choice; runtime uses pooled Supabase with unprepared statements; migrations require a separate direct URL. | Postgres/Supabase adapters and migration script. |
| §12, dependency list | Add postgres.js as runtime driver and PGlite as dev-only test engine. Six current runtime dependencies, not an auth framework. | Manifest/lockfile/dependency ledger. |
| §12 versus §14, password wrapper location | Planned `core/lib/password.js` owns hashing; `core/auth/password.js` will be a facade. Neither implemented until Phase 2. | Recorded decision only. |
| §1 versus §14, loader uses Bun.Glob in core | Runtime discovery will be wrapped, not embedded in core module logic. | Phase 4 decision; no loader yet. |
| §14, test tree and supporting tooling | Add unit/embedded/postgres test groups, helpers, CI, migration tooling and database/retention/decision docs. Shared database contract is under adapter contract-tests. | Phase 1 supporting files. |
| §14, generated migrations | Normalize generated FK targets from public-qualified to schema-relative references so identical migration files support isolated test schemas. | Initial schema migration and non-public embedded contract. |
| Pasted prompt, README deferred to Phase 6 | Bring Native/Docker setup and Phase 1 architecture notes forward at the user's request. | README and optional root Compose file. |

At the Phase 1 checkpoint those features were deferred. Sessions/logging are now implemented
through Phase 3; module discovery, posts/history and private uploads through Phase 4. HTTP/client
flows arrive in Phase 5; demo seeds, full recovery/handover and deployment remain deferred. Export/import/verify, additional UID
strategies, SQLite, S3 and additional hosting remain stubs or deferred scope.

## Phase 2 approved refinements

| Specification location | Decision / exact difference | Implementation |
| --- | --- | --- |
| §5, account identity | Trim usernames, preserve casing, and enforce uniqueness on `lower(username)` even after soft deletion. Unicode look-alikes remain distinct. | New 0002 migration; Phase 1 SQL/snapshots unchanged. |
| §7, allocation / preceding Phase 1 decision | Service-created accounts allocate inside the account transaction after authorization and validation. Rejected creations roll back allocation; standalone allocations still commit separately. Committed UIDs remain immutable through role changes. | Transaction-bound counter and account service. |
| §5, subsets and admin peers | Define developer role/module/action grants and restricting admin subsets; reject subsets exceeding role grants. Exact entries replace wildcard entries. All peer mutations must fit both existing and proposed grants within the actor's, including password resets/deletion. | Config validator, policy engine and account service. |
| §5, visibility | Admins with module view grants read all visibility values; IT reads everything. Members require a view grant even for their own posts; cross-viewing requires configured cross-view permission, matching creator identity, current member role and permitted visibility. UID prefixes no longer determine authorization; this supersedes the historical Phase 2 prefix restriction. | Pure evaluator, ownership/member helpers and JSON vectors; no stored-ID or schema changes. |
| §5, policy failures | Define sixteen stable allow/deny codes in one module; validation, uniqueness, password-backend and slot failures are distinct service errors. | Reason-code module and error types. |
| §9–10, passwords | Argon2id v19: 65,536 KiB, two iterations, parallelism one; configurable minimum 12 characters and maximum 1,024 UTF-8 bytes. No trim/normalization. Expose rehash detection without automatic rehashing yet. | Password wrapper and auth facade. |
| §12 versus §14, password boundary | Implement the approved library boundary/facade split and add optional @node-rs/argon2 2.2.2 for Node; Bun does not require it. | Manifest/lockfile and interoperability tests. |
| Phase ordering, §8–10 safeguards | Bring atomic account mutation audit rows and session revocation forward from Phase 3. Denial audits run after rollback and failures surface. Full logger, hooks, login and session lifecycle remain deferred. | Existing log/session schema and account service. |
| §14, testing | Run shared restricted-role account/migration contracts on embedded and real Postgres, with real concurrency tests and Node 22.20.0 in CI. | Test contracts, JSON vectors and workflow. |

## Phase 3 approved revisions

- Section 7: service-created guests allocate inside the session/visit transaction. Capacity
  can yield an untracked public anonymous visitor with no UID; standalone counters are unchanged.
- Sections 8-10: mandatory and limitable audit classes replace blanket indefinite retention.
  IT/successful auth/lockout transitions/mutations remain mandatory. Ordinary password failures
  are limitable at 100%/180 days; ordinary session failures default silent with a separate switch.
  Guest visits are once per session and sampled; issuance cleanup writes no audit. Explicit
  host cleanup/retention remains mandatory and rollback-safe with short timeouts.
- Section 10: non-locking statement-snapshot validation replaces per-request row locking; only
  due touches lock/recheck state. __Host- cookies, 60-second touches and a localhost-only
  development exception are explicit defaults. Phase 5 login CSRF must work without a guest.
- Configuration adds free/standard/unbounded volume profiles; transaction/security invariants
  remain fixed. Request limiting is Phase 5; storage quotas/version depth are Phase 4.
  Current free-tier assumptions, actual Supabase concurrency and budgets remain unverified.

## Phase 3.5 and 4 approved revisions

- All repository code/config/tests/tooling are TypeScript. Public types live with their owners;
  erasable syntax supports Bun and native Node 22.20.0 without a build. Earlier .js paths in
  the decision tables are historical. Explicitly undefined role grant entries now fail validation.
- Owner code/SQL remains above IT application control. Provider-default hardening, repeated
  inventory repair, independent catalog checks and retained owner ADMIN/SET authority protect
  application objects while permitting deliberate owner changes and fixture recovery.
- Module files are authoritative; explicit synchronization stores serializable metadata only.
  Definitions constrain central grants, content and session rules, with IT permission override.
  Removing a definition preserves data and fails ordinary operations closed.
- One typed value or one immutable file per post; optimistic revisions prevent stale writes.
  Previous snapshots and mandatory audits share the mutation transaction. Service-created
  post counters roll back with rejected mutations, superseding the standalone-allocation
  interpretation for posts as accounts and guests already do.
- History needs current view/update authority. Restoring it revalidates current contracts and
  creates a new recoverable version. Depth targets guide reviewed cleanup; they do not block
  edits or cause automatic pruning. Permanent post purge requires soft deletion first.
- Supabase REST/private disk storage is implemented without new dependencies; S3 stays a stub.
  Signed uploads reserve staging/final capacity, verify bytes/type/hash and recheck authority
  before attachment. Unknown legacy charges require owner inspection; retained/history files
  and pending reservations count toward quotas until physical deletion is confirmed.
- Free storage starts at 10 MiB per file and 400 MiB total. Quotas block new file reservations,
  not reads/text/retained restoration; database soft caps only report. Abandoned uploads wait
  for both the configured age and capability expiry. No scheduler is introduced.
- IT cleanup binds exact targets/revisions and actor for five minutes; batches include audit
  and file-state writes, default 100/max 500 rows. Logs survive purge and Storage failures
  remain visible/retryable outside the database transaction.
- Anonymous public reads require module opt-in, central view-only view grants and module
  visibility; there is no identity, history/trash access or protected-file access.
- Phase 4 is backend-only, with green Actions recorded in PHASE-4.md. HTTP routes, React UI, login/IT flows and
  module scaffolding remain later work. Owner tools already exist; the IT dashboard does not.


## Phase 5 additions and phase-order changes

- Initial IT creation is brought forward to an owner-only preview/apply command with empty-table
  and current-migration gates. Full recovery/handover, demo seeds and deployment remain Phase 6.
- Add a Hono fetch app and separate native Bun hosting boundary, functional React/Vite/Router 7
  starter, registry client entries and explicit module scaffolding. Root / is now a valid unique
  module route; _template is excluded. No SQL/schema/permission editor is supplied.
- Normal/IT authentication is implemented with atomic bookkeeping/session/audit and DB-clock TOTP
  replay protection. Verification/rehashing is outside the account lock, followed by a hash-snapshot
  recheck. Representation-only rehash does not impose the current minimum length or revoke other
  sessions. The global account administration lock itself is retained.
- Independent five-minute login CSRF works at guest capacity. Unsafe cookie requests add consistent
  Origin/Fetch Metadata verification; cookies renew from stored deadlines, preserving touch throttle.
- Persistent coarse-window rate rows enforce configured request/guest/ordinary audit caps. Mandatory
  events remain uncapped. Defaults for authentication safeguards persist across all profiles.
- Bun trusts only socket IP; deployed-host forwarding, TLS and function regions remain Phase 6.
- Explicit starter grants enable landing/sign-in/news and admin accounts; modules still cannot widen
  central grants. Public news exposes only module-visible posts. New scaffolds receive no grants.
- Authentication bodies are 8 KiB, ordinary JSON 256 KiB, local uploads 30 seconds; all developer
  overrides are validated. Native Node support covers server/core imports; Bun remains the supplied
  listener/test runner, and browser code is bundled.
- 0006 adds rate_windows and last_totp_step without rewriting earlier SQL/snapshots or policy vectors.

## Phase 6 deployment and recovery

Deployment readiness adds shared host composition, Vercel Web fetch routing, a reproducible server
module manifest, and manual environment cutover. It does not deploy. Recovery is host-only and
preview-first, preserving the IT UID while using private generation/binding to retire stale instances.
Legacy generation-one compatibility ends at reviewed rotation. Demo seeds require explicit empty local
isolation; export/import/verify and mandatory-log export/pruning remain deferred. Code/SQL retains
highest authority, including deliberate bounded/audited owner repair. No new runtime dependency.
