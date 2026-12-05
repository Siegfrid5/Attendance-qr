# Phase 3.5a - Hybrid TypeScript adoption

Implemented locally on `codex/phase-3-5a-typescript`, starting at
`bd5b2cc762c281a35046df3e7c136dbd8016cc20`. GitHub confirmed that exact Phase 3 merge
[passed Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38392164829).
This adoption has no Actions result yet: nothing was pushed or tagged. Phase 4 is untouched.
The user explicitly selected local commits after resolving the conflicting commit instructions.

## Baseline and final verification

Recorded before editing source/tooling: Bun 1.3.14; Node 22.20.0; the clean branch point;
73 static module export inventories and runtime exports for all 38 selected modules;
SHA-256 hashes for all nine migration SQL/snapshot/journal files; and Drizzle's schema result.
The local Postgres baseline uses the existing optional compose file, a separate
`dovetail-phase35a` compose project, Postgres 17, and isolated test schemas. No Supabase
credentials were changed, no application schema was reset, and Docker remains optional.

| Run / tier | Before: pass / skip / fail | After: pass / skip / fail |
| --- | --- | --- |
| Without database URL: unit | 95 / 0 / 0 | 95 / 0 / 0 |
| Without database URL: embedded | 8 / 0 / 0 | 8 / 0 / 0 |
| Without database URL: real Postgres | 0 / 19 / 0 | 0 / 19 / 0 |
| Local Postgres, CI=true: unit | 95 / 0 / 0 | 95 / 0 / 0 |
| Local Postgres, CI=true: embedded | 8 / 0 / 0 | 8 / 0 / 0 |
| Local Postgres, CI=true: real Postgres | 19 / 0 / 0 | 19 / 0 / 0 |

`bun test` runs with the default unit deadlines and 30-second real-test deadlines. The
no-database runs explicitly remove TEST_DATABASE_URL and CI and disable dotenv loading;
the full runs supply only the throwaway local database URL and CI=true to the child process.
No test assertions, timeouts, observer windows or retries were weakened/added.

Baseline full suite: **122 passed, zero skips/failures, 95.75 seconds**.
Baseline without database: **103 passed, 19 explicit skips, zero failures, 15.88 seconds**.
Final full suite: **122 passed, zero skips/failures, 69.73 seconds**.
Final without database: **103 passed, 19 explicit skips, zero failures, 37.54 seconds**.

Before source changes, the hosted baseline finished **18 passed / 0 skipped / 1 failed**
in 4,158.69 seconds. The unchanged actor-demotion race failed its fixed five-second
advisory-lock observer. The user chose local Postgres to establish the all-green baseline;
that same case passed locally before and after conversion. Hosted production performance
is not established by these results, and the hosted failure is not counted as a passing run.

During conversion, a misplaced import extension was corrected, and an executable-syntax
comparison caught Windows Unicode fixture corruption; the exact original literals were
restored. An interim full no-database run timed out two Node password cases at the existing
five-second limit. Isolated probes passed unchanged, and the final full runs above passed
with those same limits. These interim failures are not hidden by the final counts.

| Check | Before | After |
| --- | --- | --- |
| Node 22.20.0 native erasable .ts probe | Passed, before selecting tooling | Passed; no flag/build/loader |
| Bun -> Node and Node -> Bun password verification | Passed | Passed |
| Bun without optional backend / Node missing-backend error | Passed | Passed |
| Bun/Node session digest and CSRF interoperability | Passed | Passed |
| Module export names | Recorded 73 static / 38 runtime | Identical; zero differences |
| Drizzle generate | No schema changes (seven tables) | No schema changes (seven tables) |
| Nine migration SQL/snapshot/journal hashes | Recorded | Byte-identical; zero differences |
| Strict application JS/TS typecheck | Not configured | Clean |

The 38 converted modules have identical executable ASTs after type erasure and extension
normalization. The other 35 JavaScript modules also match, except for the required scanner
extension/owner updates and the JSON import attribute. Test names, cases, malformed-input
fixtures, assertion logic, SQL, errors, action ordering and defaults remain unchanged.
Boundary checking now scans both JS and TS, ignoring installed dependencies and local scratch
files. The JSON vectors remain byte-identical.

## Scope and contracts

All 38 requested modules were renamed using git mv. None was deferred or left unconverted.
Tests, host scripts, the auth facade and portability stubs remain JavaScript, with JSDoc
contracts for callbacks, SQL projections, malformed inputs and intentionally partial mocks.
There are no any annotations, ts-ignore, ts-expect-error or ts-nocheck suppressions.

| Contract | Owning TypeScript module / named types |
| --- | --- |
| Policy / grants | core/rbac/policy-engine.ts: PolicyInput, PolicyDecision, PolicyConfig, PolicyActor, PermissionSubject, PostResource, AccountResource |
| Actions / reasons | core/rbac/reason-codes.ts: Action, ReasonCode (derived from the unchanged constants) |
| Database / adapters | core/lib/db.ts: SqlExecutor, SqlTransaction, DatabaseTransaction, Database, DatabaseAdapter, DatabaseAdapterOptions, DatabaseOrm |
| Atomic counters / UID | core/uid/counter.ts: CounterName, CounterStore; generator.ts: UidGenerator, UidGeneratorOptions |
| Accounts | core/accounts/account.model.ts: AccountRow, PublicAccount; account.service.ts: AccountService, AccountServiceOptions |
| Sessions / store | core/session/session-manager.ts: SessionManager, SessionManagerOptions, SessionMetadata, SessionActor, ValidatedSession, IssuedSession, AnonymousSession, AuthenticatedIssuance; stores/database.ts: SessionRow, SessionStore |
| Transport / cookies | core/logging/session-bridge.ts: SessionBridge, BridgeResult, BridgeRequestOptions, SessionBridgeOptions; core/session/cookies.ts: CookieContext |
| Logger / hooks | core/logging/logger.ts: Logger, LoggerOptions, LoggerTransaction, LoggerEvent, StoredAuditEvent, AuditContext, LogKind, MandatoryKind, LimitableKind, LogClass; hooks.ts: HookEntry, HookHandler, HookEvent, HookResult, HookFailure, HookDispatchOptions |
| Password boundary | core/lib/password.ts: PasswordPolicy, RehashPolicy, HashOptions, PasswordBackend |
| Configuration | core/lib/validate.ts: DovetailConfig, RolesConfig, PermissionsConfig, UidConfig, SessionConfig, LoggingConfig, LimitsConfig, LimitsProfile, LimitsOverrides, ResolvedLimits, Role, AccountStatus, GrantMap, CreateAccountInput, UpdateAccountInput |
| Errors | core/errors/index.ts: unchanged public error classes; typed ErrorOptions/cause and AuthorizationError.reason |

Config shapes infer from the existing Zod schemas; hook signatures and partial limits override
shapes refine those inferred types without altering validation. Editable defaults use satisfies
checks and expose the complete shape rather than accidentally freezing the initial literal values.
SQL projection types describe database results, not new runtime validators. SQLite/hashed/
alphabetical strategy stubs still only throw their unchanged not-implemented errors.

## Tooling and runtime

TypeScript 5.9.3, @types/bun 1.3.14 and @types/node 22.20.5 are exact dev-only dependencies.
The lockfile adds these and the declaration-only bun-types/undici-types packages; no prior
resolved dependency changes. Runtime and optional dependency pins are unchanged.

The config enables strict, noEmit, allowJs, checkJs, verbatimModuleSyntax,
allowImportingTsExtensions and erasableSyntaxOnly, with NodeNext module resolution. The required
CI typecheck runs before the three tiers; Node 22.20.0 import smoke paths now use .ts.
Only vendor declaration checking is skipped; no repository source/test/script is excluded
other than ignored scratch files and installed dependencies.

[Node 22.20.0's documented native type stripping](https://nodejs.org/download/release/v22.20.0/docs/api/typescript.html)
was verified with an actual typed .ts module and explicit .ts value/type imports before
choosing tooling. No workaround was needed. Node ignores tsconfig at runtime, so typecheck
remains mandatory. No enums, runtime namespaces, parameter properties or transform-only
syntax is introduced. Publishing a future npm package would need emitted JavaScript: Node
does not strip TypeScript inside node_modules. That packaging work is not part of this clone-based adoption.

## Compiler findings

| Location | Finding / preserved behavior | Suggested later fix |
| --- | --- | --- |
| core/rbac/policy-engine.ts:24; core/lib/validate.ts grant shape | Explicit undefined role entries pass the optional Zod grant schema. canDelegate then calls Object.keys(undefined), throwing TypeError. Reproduced with grants={admin:undefined}; absent keys remain supported. A non-null type assertion preserves the exact existing expression; it does not fix the bug. | Reject explicitly undefined entries during config validation, or deliberately treat them as absent in delegation. User decision required before changing behavior. |

Library declaration bridges, rather than application bug fixes:

- core/lib/db.ts keeps the pinned Drizzle private queryObjects call behind an explicit
  structural type. Its ORM transaction and raw SQL still share the same connection.
- The dev-only PGlite transaction offers query(), while Drizzle's declarations require the
  complete client; the existing test-driver call is preserved with an explicit assertion.
- core/lib/password.ts accesses the same native Argon2 Algorithm/Version objects as before.
  The package declares ambient const enums, which conflict with verbatimModuleSyntax; an
  erased structural assertion uses the package's Options types without changing runtime values.

No discovered application inconsistency was silently fixed.

## Local commit sequence

These commits form one adoption series. Validation above applies to the final tree, not
independent checkouts of the intermediate rename/type-addition commits.

| Commit | Group |
| --- | --- |
| e6bdf1e | Tooling and 100% content-preserving rename history for all 38 modules |
| 3814783 | Core contracts and typed JavaScript callers/fixtures |
| b2d81ac | Database adapters and schema |
| 399bbaa | Editable configuration |
| Documentation commit containing this report | README, current architecture/dependency/UID docs and baseline comparison |

The secret scan checked tracked files and new report/tooling files against local credential
values and token/credentialed-URL patterns without printing values; no findings. .env remains
ignored and untracked; bun.lock is tracked. Staged files contained only this adoption's code,
tooling/tests and documentation; no diagnostics, scratch helpers or database directories.
Git diff --check passed. Automatic approval review rejected an optional broad line-ending
rewrite as an unnecessary side effect; it was dropped. Existing Git LF attributes perform
normalization when staging; immutable migration bytes were never rewritten.

## Follow-ups

- **Compiler finding: decision pending.** Explicitly undefined role-grant entries remain
  accepted by config validation and can make delegation throw. The intended fix is to
  reject explicitly undefined entries in configuration validation, as a separate commit
  after merge. Missing grant keys must remain supported; no behavior fix is included here.
- **Actor-demotion observer.** Replace the timing-based, five-second advisory-lock observer
  in tests/postgres/accounts.test.js with a deterministic barrier in a separate commit.
  Preserve the actor-reload, denial, counter rollback and audit assertions.
- **Node password-test timing.** Watch the observed five-second timeout flakiness in the
  Bun/Node compatibility and missing-backend probes. Keep the existing assertions and
  deadlines; investigate timing rather than masking failures with retries.
- **Upgrade checks.** Recheck core/lib/db.ts:14 (the private Drizzle queryObjects bridge)
  and core/lib/db.ts:22 (the PGlite transaction/client assertion) when upgrading Drizzle.
  Recheck core/lib/password.ts:36-37 (native Algorithm/Version assertions using NativeOptions)
  when upgrading Argon2, including cross-runtime verification and optional-backend behavior.

### Reusable verification evidence

The chosen location is ignored scratch storage: `C:\dev\dovetail\.local\`. Nothing from it
is committed under scripts/dev. The original phase35a-export-baseline.json and
phase35a-migration-baseline.json remain preserved alongside phase35a-exports.mjs,
phase35a-compare.mjs and phase35a-compare-static.mjs. Git confirms .local/ is ignored.
These helpers are pinned to the Phase 3.5a branch point and rename mappings; adapt copies
and use separately named baselines for Phase 3.5b rather than overwriting the originals.
Phase 3.5b must wait for the user's confirmation that CI is green.

Review follow-up verification compared the password and UID test files with branch point
bd5b2cc762c281a35046df3e7c136dbd8016cc20:

| Test file | Branch-point diffstat | Unicode fixture verification |
| --- | --- | --- |
| tests/unit/password.test.js | 8 insertions / 5 deletions | Three Unicode literals; both exact source spelling and decoded values are unchanged. |
| tests/unit/uid.test.js | 10 insertions / 8 deletions | No Unicode literals at either revision. |

The combined diff is 18 insertions / 13 deletions across two files. The changes consist
of import extensions and JSDoc/type assertions; no fixture or assertion change is included.

## Unverified

- Phase 3.5a GitHub Actions/Linux regression: workflow updated locally; no push was authorized.
- A new complete hosted suite for this TypeScript revision; the failed pre-change hosted
  observer remains recorded above. Local real-Postgres verification is separate evidence.
- Existing Supabase production latency, quota accounting and recovery gaps from Phase 3
  remain open. This adoption does not claim new provider verification.

## Recorded export inventory

The following baseline export names are unchanged after conversion. Paths ending in .ts
were .js at the branch point. Selected converted modules were compared by actual import;
remaining JavaScript modules were compared statically to avoid executing test/CLI entry points.
Type-only exports are erased and are intentionally not included.

| Module after adoption | Baseline and final executable exports |
| --- | --- |
| `adapters/contract-tests/accounts.contract.js` | `FIXTURE_PASSWORD`, `IT_UID`, `accountConfig`, `rejected`, `runAccountsContract`, `seedIT` |
| `adapters/contract-tests/database.contract.js` | `runDatabaseContract` |
| `adapters/contract-tests/maintenance.contract.js` | `runMaintenanceContract` |
| `adapters/contract-tests/privileges.contract.js` | `runGrantHardeningContract`, `runPrivilegeContract` |
| `adapters/contract-tests/sessions.contract.js` | `runSessionsContract`, `sessionFixture` |
| `adapters/contract-tests/username-migration.contract.js` | `runUsernameMigrationContract` |
| `adapters/database/postgres.adapter.ts` | `createPostgresAdapter` |
| `adapters/database/sqlite.adapter.ts` | `createSqliteAdapter` |
| `adapters/database/supabase.adapter.ts` | `createSupabaseAdapter` |
| `config/limits.config.ts` | `default`, `profiles` |
| `config/logging.config.ts` | `default` |
| `config/permissions.config.ts` | `default` |
| `config/roles.config.ts` | `default` |
| `config/session.config.ts` | `default` |
| `config/uid.config.ts` | `default` |
| `core/accounts/account.model.ts` | `accountInput`, `publicAccount`, `validateAccountState` |
| `core/accounts/account.service.ts` | `createAccountService` |
| `core/auth/password.js` | `hashPassword`, `needsRehash`, `validatePassword`, `verifyPassword` |
| `core/errors/index.ts` | `AccountConflictError`, `AccountNotFoundError`, `AccountSlotError`, `AuthorizationError`, `ConfigurationError`, `CsrfError`, `DatabaseError`, `DovetailError`, `GuestCapacityError`, `InputValidationError`, `InvalidUidError`, `NotImplementedError`, `PasswordError`, `SessionError` |
| `core/lib/db.ts` | `bigint`, `boolean`, `check`, `createEmbeddedDb`, `createPostgresDb`, `foreignKey`, `index`, `integer`, `jsonb`, `pgTable`, `postgresTransaction`, `readMigrationFiles`, `sql`, `text`, `timestamp`, `uniqueIndex` |
| `core/lib/filetype.ts` | `detectFileType` |
| `core/lib/http.ts` | `createHttpApp` |
| `core/lib/password.ts` | `hashPassword`, `needsRehash`, `validatePassword`, `verifyPassword` |
| `core/lib/totp.ts` | `Secret`, `TOTP` |
| `core/lib/validate.ts` | `resolveLimits`, `validateAccountInput`, `validateConfig` |
| `core/logging/hooks.ts` | `dispatchHooks`, `validLocalRedirect` |
| `core/logging/logger.ts` | `classifyEvent`, `createLogger` |
| `core/logging/session-bridge.ts` | `createSessionBridge` |
| `core/portability/export.js` | `default` |
| `core/portability/import.js` | `default` |
| `core/portability/manifest.js` | `default` |
| `core/portability/schema-version.js` | `default` |
| `core/portability/verify.js` | `default` |
| `core/rbac/guards.ts` | `authorize` |
| `core/rbac/member-visibility.ts` | `canViewOtherMember` |
| `core/rbac/ownership.ts` | `ownsPost` |
| `core/rbac/policy-engine.ts` | `canDelegate`, `effectiveActions`, `evaluatePolicy`, `grantActions` |
| `core/rbac/reason-codes.ts` | `ACTIONS`, `REASONS` |
| `core/session/cookies.ts` | `assertCookieContext`, `cookieHeader`, `readCredentials` |
| `core/session/session-manager.ts` | `ACCOUNT_LOCK`, `createSessionManager` |
| `core/session/stores/database.ts` | `readSession` |
| `core/session/tokens.ts` | `assertSessionSecret`, `csrfKey`, `csrfToken`, `newSessionToken`, `sessionDigest`, `verifyCsrf` |
| `core/uid/counter.ts` | `allocateCounter` |
| `core/uid/generator.ts` | `createUidGenerator` |
| `core/uid/post-uid.ts` | `createPostUid` |
| `core/uid/strategies/alphabetical.ts` | `default` |
| `core/uid/strategies/default.ts` | `formatAccountUid` |
| `core/uid/strategies/hashed.ts` | `default` |
| `db/schema/index.ts` | `accounts`, `logs`, `modules`, `posts`, `sessions`, `uidCounter`, `versions` |
| `dovetail.config.ts` | `default` |
| `drizzle.config.js` | `default` |
| `scripts/export.js` | (none) |
| `scripts/import.js` | (none) |
| `scripts/maintenance.js` | `cleanupSessions`, `databaseBudget`, `limitableKinds`, `retainLogs` |
| `scripts/migrate.js` | `applyMigrations`, `dovetailObjects`, `migrateFromEnvironment`, `migrationsFolder` |
| `scripts/test-db.js` | (none) |
| `scripts/verify.js` | (none) |
| `tests/embedded/accounts.test.js` | (none) |
| `tests/embedded/database.test.js` | (none) |
| `tests/embedded/phase3.test.js` | (none) |
| `tests/embedded/privileges.test.js` | (none) |
| `tests/helpers/embedded.js` | `createEmbeddedAdapter` |
| `tests/helpers/runtime.js` | `grantCreatedTestRole`, `postgresTestTimeout`, `withRuntimeDatabase` |
| `tests/postgres/accounts.test.js` | (none) |
| `tests/postgres/database.test.js` | (none) |
| `tests/postgres/phase3.test.js` | (none) |
| `tests/unit/config.test.js` | (none) |
| `tests/unit/import-boundaries.test.js` | (none) |
| `tests/unit/password.test.js` | (none) |
| `tests/unit/permissions.test.js` | (none) |
| `tests/unit/phase3.test.js` | (none) |
| `tests/unit/rbac.test.js` | (none) |
| `tests/unit/uid.test.js` | (none) |
