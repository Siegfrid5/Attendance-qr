# Phase 3.5b - Complete TypeScript adoption

## Starting point and scope

Implemented locally on codex/phase-3-5b-typescript from
`7337b865d46322862907e5aa14575f33a161474b`, the approved green Phase 3.5a branch commit.
The user supplied [Actions run 38415308012](https://github.com/Siegfrid5/Dovetail/actions/runs/38415308012),
which was checked before implementation: typecheck, unit, embedded, real Postgres and
Node smoke steps all succeeded. Its logs show 95 unit, 8 embedded and 19 real-Postgres
passes, zero failures/skips, and successful Node password/backend and Web Crypto probes.
Starting from that branch did not require a merge.

All 35 remaining JavaScript modules were renamed with git mv: 22 test/helper/shared-contract
files and 13 core facade/stub, CLI and tooling files. The rename-only commit records 100%
content-preserving history. The existing repository now has 73 TypeScript modules and zero
tracked JavaScript files. None was left unconverted. Deferred portability remains deferred;
Phase 4 was not started. No runtime behavior, SQL, export name, error message, fixture,
assertion, deadline or retry policy was changed.

## Before and after verification

Bun 1.3.14, Node 22.20.0 and the existing optional Docker Postgres 17 container were used.
Tests used isolated schemas against the loopback local database only. No Supabase endpoint
was contacted, no application schema reset, and no credential file changed. Full runs
explicitly set CI=true and the original 30-second real-test deadline; no-database runs remove
CI/database variables and disable dotenv. Default five-second unit deadlines remain unchanged.

| Mode / tier | Baseline pass / skip / fail | Final pass / skip / fail |
| --- | --- | --- |
| Local database + CI=true: unit | 95 / 0 / 0 | 95 / 0 / 0 |
| Local database + CI=true: embedded | 8 / 0 / 0 | 8 / 0 / 0 |
| Local database + CI=true: real Postgres | 19 / 0 / 0 | 19 / 0 / 0 |
| No database: unit | 95 / 0 / 0 | 95 / 0 / 0 |
| No database: embedded | 8 / 0 / 0 | 8 / 0 / 0 |
| No database: real Postgres | 0 / 19 / 0 | 0 / 19 / 0 |

Full-suite durations: baseline 38.87 seconds; final 75.74 seconds (122 cases across 14 files).
No-database durations: baseline 35.24 seconds; final 36.09 seconds (103 passes, 19 skips).
These observations are not a performance benchmark or evidence of production latency.

The first unchanged baseline attempt had **121 passes / zero skips / one failure** in
156.95 seconds: the 200-allocation concurrency case exceeded its existing 30-second deadline.
Postgres inspection after completion showed no lingering blocked work. That case passed in
isolation in 1.15 seconds; a serial full-suite diagnostic then established the passing baseline
above, before any source change. Several earlier cases were also slower, but the cause was
not conclusively established. This failure is retained as evidence rather than omitted.
No test-source retries or increased deadlines were introduced.

| Check | Baseline | Final |
| --- | --- | --- |
| Strict typecheck | Clean, including checked JavaScript | Clean, TypeScript only |
| Bun -> Node / Node -> Bun password verification | Passed | Passed |
| Bun without optional backend / Node missing-backend error | Passed | Passed |
| Bun/Node digest and CSRF interoperability | Passed | Passed |
| Export-name inventory | Recorded all 73 modules | Identical across all 73 |
| Actual safe runtime imports | Recorded 45 modules | Identical exported names |
| Executable ASTs | Recorded all 73 modules | Identical after type erasure and extension normalization; no comparison exclusions |
| Unicode fixtures | Exact source spellings and decoded values recorded | Identical across all modules, including the three password Unicode literals |
| Drizzle generate | Seven tables; no schema changes | Seven tables; discovers drizzle.config.ts; no changes |
| Migration history, vectors and lockfile | Eleven SHA-256 hashes recorded | Byte-identical: nine SQL/snapshot/journal files, policy JSON and bun.lock |
| Original 3.5a scratch files | Thirty-four hashes recorded | All unchanged |

Six separate credential-free CLI checks passed: test-db and migration/maintenance credential
guards exit 1 with their original messages; export/import/verify CLIs exit 1 with their unchanged
not-implemented errors. Bun and Node safely import the facade, portability stub, migration,
maintenance and Drizzle-config modules with zero output and exit 0. CLI guards do not run
when those modules are imported. The test-db command remains Bun-specific. Native Node
execution needs no loader, flag or build; CI keeps Node 22.20.0.

## Types and tooling

JSDoc type annotations became erasable parameter, variable, generic and assertion syntax;
explanatory comments remain. Existing core/database/config contracts are reused. No enums,
runtime namespaces, parameter properties, any annotations or TypeScript suppressions were
introduced. Malformed fixtures and deliberately partial mocks retain explicit type assertions;
SQL projections are types, not new runtime validation.

New named type-only contracts include:

- MaintenanceOptions, RetentionOptions, BudgetOptions, SessionCleanupResult,
  LogRetentionResult, TableSize, PruneCandidate and DatabaseBudgetResult in scripts/maintenance.ts.
- MigrationLedgerRow, MigrationDatabase and MigrationEnvironment in scripts/migrate.ts.
- RuntimeFixtureCallback, RuntimeWrapper, RuntimeWrapperReturn and CapturedOutcome in
  tests/helpers/runtime.ts; SessionFixture and SessionFixtureCallback in the shared session contract.
- Typed password/backend/Web Crypto subprocess results in unit tests, with generic fixture
  parsing that preserves the existing JSON.parse behavior.

The compiler now uses allowJs=false, with checkJs removed and only TypeScript included.
Existing strict, noEmit, verbatimModuleSyntax, allowImportingTsExtensions and erasableSyntaxOnly
settings remain. CI rejects tracked .js files before typechecking. Package commands and
boundary-owner paths use the renamed files; Node CI smoke checks also cover the facade and
host module imports. Dependency versions and the complete lockfile are unchanged.

## Compiler findings and follow-ups

One pre-existing annotation inconsistency was found in the maintenance cutoff helper:
its JSDoc claimed number, but the query returns a timestamp (Date or string according to
its driver). The projection type now correctly describes Date|string. Only the annotation
changed: the SQL, returned value and caller behavior are identical. The embedded query
wrapper also passes its caller's Row generic to PGlite's typed query API; this is erased
syntax preserving the same driver call.

The following remain separate work, rather than behavior fixes in this adoption:

- Reject explicitly undefined grant entries during config validation, as intended after merge;
  the currently recorded delegation TypeError behavior remains unchanged.
- Replace the timing-based actor-demotion observer with a deterministic barrier in a separate commit.
- Watch the Node password deadlines and the observed local allocation deadline variability;
  investigate rather than mask failures with retries or relaxed assertions.
- Recheck the pinned Drizzle/PGlite and native Argon2 type bridges on dependency upgrades.

No newly discovered runtime inconsistency was silently fixed.

## Evidence, safety and review state

Original 3.5a artifacts stay in ignored .local/. New evidence uses separate phase35b names:
phase35b-baseline.json contains exports, ASTs, exact Unicode source/value pairs, immutable
hashes and prior-tool hashes; phase35b-baseline.mjs and phase35b-compare.mjs capture/compare
both JS and TS without overwriting 3.5a data. Test wrappers and redacted diagnostic logs also
remain ignored or in the OS temporary directory. No developer helper is added to tracked scripts.

Historical phase reports retain their original inventories. Current README, architecture,
database and dependency docs describe the completed adoption. The former 3.5a Actions gap
is closed by the linked actual run; this does not establish Actions results for 3.5b.

Local commits form one adoption series; validation applies to the completed tree, not
individual intermediate checkouts:

| Commit | Group |
| --- | --- |
| b6050f4 | Content-preserving rename history for all 35 modules |
| 705f1a5 | Runtime/host maintenance and migration types |
| 70189ff | Tests, helpers and shared contracts |
| 921d431 | Compiler/CI source inventory and CLI commands |
| Documentation commit containing this report | Current docs and before/after verification |

The safety scan checked 104 tracked/new files against local credential values and
credentialed-URL/token patterns without printing values; it found no secrets. .env is
ignored and untracked, scratch artifacts remain ignored, and the lockfile and migration
history are unchanged. Git diff --check passed. Only the intended adoption files and
current documentation were staged. No push, merge or tag is included.

## Unverified

- These grant/race follow-up commits have no GitHub Actions result; no push is authorized.
  Phase 3.5b was subsequently verified green in
  [run 38422325949](https://github.com/Siegfrid5/Dovetail/actions/runs/38422325949),
  and its merge commit in [run 38422539251](https://github.com/Siegfrid5/Dovetail/actions/runs/38422539251).
- A new hosted run of this revision and the earlier production performance, provider size-accounting
  and recovery questions remain unverified. Local Postgres results do not close them.
- Supabase endpoint/pooler behavior was not rechecked during this migration; previous results remain
  historical evidence for their tested revisions.

## Converted module inventory

Every listed .ts file was .js at the verified branch point; all executable exports are unchanged.

- adapters/contract-tests/accounts.contract.ts
- adapters/contract-tests/database.contract.ts
- adapters/contract-tests/maintenance.contract.ts
- adapters/contract-tests/privileges.contract.ts
- adapters/contract-tests/sessions.contract.ts
- adapters/contract-tests/username-migration.contract.ts
- core/auth/password.ts
- core/portability/export.ts
- core/portability/import.ts
- core/portability/manifest.ts
- core/portability/schema-version.ts
- core/portability/verify.ts
- drizzle.config.ts
- scripts/export.ts
- scripts/import.ts
- scripts/maintenance.ts
- scripts/migrate.ts
- scripts/test-db.ts
- scripts/verify.ts
- tests/embedded/accounts.test.ts
- tests/embedded/database.test.ts
- tests/embedded/phase3.test.ts
- tests/embedded/privileges.test.ts
- tests/helpers/embedded.ts
- tests/helpers/runtime.ts
- tests/postgres/accounts.test.ts
- tests/postgres/database.test.ts
- tests/postgres/phase3.test.ts
- tests/unit/config.test.ts
- tests/unit/import-boundaries.test.ts
- tests/unit/password.test.ts
- tests/unit/permissions.test.ts
- tests/unit/phase3.test.ts
- tests/unit/rbac.test.ts
- tests/unit/uid.test.ts

## Post-merge follow-up: defined grant entries

This approved behavior fix follows the TypeScript adoption; the earlier compiler-finding
record describes the historical behavior and remains intact. The branch starts from
main **55676e9487b3e187a01def2fccda0140591144cd**, verified green in
[Actions run 38422539251](https://github.com/Siegfrid5/Dovetail/actions/runs/38422539251).
Both TypeScript PRs (#5 and #6) are merged.

Configuration now rejects each explicitly present undefined role map with ConfigurationError
and its full path (for example, permissions.grants.admin), plus guidance to omit the role
or use an empty grant map. Omitted roles, empty maps, empty action arrays, exact-module
wildcard overrides and subset restrictions retain their behavior. Public exports/types and
delegation logic are unchanged. The grant test file passed **11 tests, zero failures**,
including eight new unit cases, and strict typechecking passed.

## Post-merge follow-up: deterministic actor-demotion race

The restricted-role race uses test-only transaction execute wrappers around the original
advisory-lock SQL. Demotion pauses after it acquires that real lock. Creation signals when
it invokes its own real lock query, before awaiting it, then demotion is released to commit.
Creation must acquire its lock before reading the actor and must read the committed
view-only role. The existing denial reason, counter, absent account and denial-audit checks
remain; successful demotion and the observed read role are also asserted. Production account
service code, locking behavior, SQL and interfaces are unchanged.

PID lookup, pg_locks polling, sleeps and the independent five-second observer were removed.
Every barrier/completion wait has a specific event label, using one deadline at 95% of the
existing overall postgresTestTimeout measured before fixture setup. The remaining 5% is
reserved for reporting and cleanup, not a timeout increase. Premature operation completion
propagates its failure; timers are cleared, the demotion gate is released in finally and
started operations settle before isolated-schema teardown. No assertion or production
maintenance timeout was relaxed, and no retry logic was added.

### Mutation check and local results — 2026-10-13

The targeted race passed once (1.62 seconds). The account service was then deliberately
reordered locally to load the actor before acquiring its advisory lock. The targeted test
failed, **0 passed / 1 failed**, in 0.942 seconds, with:

> Actor was loaded before the account-mutation advisory lock was acquired

The original service was restored byte-for-byte in finally; git diff for that file was
empty. The restored targeted test passed (1.017 seconds). The deliberate mutation is not
committed and its expected failure is separate from normal-suite results.

| Final local mode | Unit pass / skip / fail | Embedded pass / skip / fail | Real Postgres pass / skip / fail |
| --- | --- | --- | --- |
| Local Postgres 17, CI=true | 103 / 0 / 0 | 8 / 0 / 0 | 19 / 0 / 0 |
| No database URLs or CI | 103 / 0 / 0 | 8 / 0 / 0 | 0 / 19 / 0 |

The configured full run passed **130 tests** in **36.38 seconds**. The no-database run
passed **111**, explicitly skipped **19**, and failed **0** in **18.75 seconds**. Bun 1.3.14
and Node 22.20.0 password compatibility, missing optional-backend behavior, and digest/CSRF
compatibility passed in both modes. Strict typechecking passed.

An earlier configured full run passed 129 and failed one unchanged import-boundary test
because its five-second deadline was exceeded (reported execution 14.18 seconds; full run
83.70 seconds). All 19 database and 8 embedded cases passed in that run. Bun repeats failed
and skipped names in its summary; they are counted once. The unchanged scanner diagnostic
then measured 41 ms for traversal of 2,670 files (73 source files), and its isolated test
passed in 68 ms. The cause of the earlier slowdown is not established. The fresh full run
above passed without source changes, increased deadlines or retry logic.

All 11 protected migration SQL/snapshot/journal, JSON-vector and lockfile hashes match the
branch point. .env and scratch evidence remain ignored and untracked. Credential scanning
found no real secrets; existing localhost README password placeholders are examples.
Evidence scripts/logs use ignored .local/grants-race-* names, leaving adoption baselines
untouched. These results are local Windows runs, not GitHub Actions or hosted Supabase.

### Open before Phase 4

- **Database grants and schema isolation:** inventory-based migration hardening already
  revokes provider-role access on existing Dovetail objects. Provider default privileges
  remain unchanged, so new-table inventory coverage and the production schema/Data API
  exposure boundary still need review before adding tables.
- **Region and Data API:** the replacement project is Sydney; production region selection
  remains deferred. Data API disabling was user-confirmed earlier, rather than independently
  inspected here; reconfirm the setting for the final deployment project.
- **Fresh hosted evidence:** one new all-green full hosted run of this final follow-up revision
  remains open. The replacement project's earlier complete hosted run remains valid historical
  evidence; no Supabase connection or credential change occurred during this work.
- **Node password timing:** retain the deferred timeout-flakiness watch and investigate any
  recurrence without relaxed assertions or retries. Drizzle/PGlite/Argon2 upgrade bridges and
  the previously recorded production accounting/recovery questions remain open as well.

Exactly two local commits are authorized for these follow-ups; no push, tag or Phase 4 work.

## Provider-role privilege hardening — 2026-10-14

This separate, uncommitted follow-up is based on **807612f** (the two grant/account-race
commits), on codex/provider-privilege-hardening. It keeps public-schema data, Drizzle schema
exports, application APIs, policy vectors and runtime behavior unchanged. Production SQL
never creates provider roles or alters supabase_admin defaults. Supabase was not connected
to, credentials were not read or changed, and no dashboard/browser action was performed.

### Implementation and tradeoff

New migration **0004_provider_privilege_defaults.sql** removes PUBLIC/provider defaults on
tables, sequences and routines for the current creator in current_schema(). It removes only
that creator's **global PUBLIC routine EXECUTE** default, the approved owner-wide exception.
Other unsafe global grants fail with a diagnostic rather than being silently revoked.
Provider-managed objects, unrelated existing ACLs and other creators' defaults remain intact.
The journal appends entry 4; all earlier SQL/snapshots and schema definitions are unchanged.

The runner checks inventoried ownership, repairs table/sequence/routine/column ACLs on every
invocation, then rejects unsafe current-owner defaults and remaining inherited exposure.
Routine revokes resolve explicit overload identities; inventory signatures use canonical
Postgres input type names (for example f(integer)), matching the independent catalog check.
Default drift or owner changes are deliberate provisioning actions, not silent repairs.
The seven application-table RLS policies remain enabled; ledger RLS state is unchanged.

A separate catalog query enumerates all fixture relations/routines and column ACLs without
inventory-name filtering, expanding NULL ACLs and checking PUBLIC, named provider roles,
grant options, inherited access, SET ROLE reachability and ownership. Inventory completeness is checked independently.
Views, materialized views, partitions, sequences and procedures are exercised, alongside
normal tables/functions. Foreign-table catalog entries are included; no FDW extension or
network source is installed by the suite. Independently grantable unsupported types fail
clearly until the audit/default policy is extended. Existing assertions were not removed or
weakened; the repeat-default baseline now follows the intentional 0004 change, with a new
assertion that an interrupted initial migration restores its initial defaults.

Real test schemas use fresh passwordless NOLOGIN migration owners; administrator/default
privileges are not reused for Dovetail creation. Test-only role provisioning uses CREATEROLE,
while actual restricted runtime checks still switch to dovetail_runtime. Teardown reverses
the fresh owner's sole global default change and removes only fixture-created objects/roles.
Administrator catalog observation remains separate. No cluster-wide DROP OWNED is used.

### Regression and expected mutation failures

Both engines verify absent/optional provider roles, present provider roles, private new
objects before repair, initial installation and upgrade, no-pending repair, column grants,
grant options, inherited permissions, non-inherited SET ROLE reachability, inherited ownership, ownership mismatch, default drift
and rollback. Existing service/counter, protected IT, append-only logging, retention and
unrelated-grant preservation contracts continue passing.

The first mutation creates unlisted future objects under safe defaults: the catalog exposure
check remains clean, but the independent completeness check fails with
**Dovetail inventory mismatch; unexpected: tables:unlisted_future_table** (plus the other
unlisted fixture objects). The fixture transaction is rolled back, restoring the inventory.

The second deliberately reinstates unsafe schema defaults in a disposable transaction and
creates unrevoked_new_table without a revoke. The privilege checker raises
**Forbidden database privileges: <isolated-schema>.unrevoked_new_table anon SELECT (direct)**.
The test asserts that object/role/privilege failure and rolls back the mutation. Subsequent
catalog, inventory and default-policy checks are clean. These are expected-failure assertions
inside passing contract tests, not normal-suite failures or production migration changes.

### Final local verification

| Mode | Unit passed / skipped / failed | Embedded passed / skipped / failed | Real Postgres passed / skipped / failed |
| --- | --- | --- | --- |
| Local Postgres, CI=true | 103 / 0 / 0 | 11 / 0 / 0 | 22 / 0 / 0 |
| No database URLs or CI | 103 / 0 / 0 | 11 / 0 / 0 | 0 / 22 / 0 |

Configured final run: **136 passed, zero skips/failures, 80.96 seconds**. No-database final
run: **114 passed, 22 explicit skips, zero failures, 27.22 seconds**. Earlier development
runs also passed; source changes led to the final full run above. No deadline/assertion was
relaxed and no retry logic was introduced. Tests use Bun **1.3.14**, Node **22.20.0**, local
Postgres **17.11** and disposable PGlite. Bun/Node password hashes, missing optional-backend
behavior and digest/CSRF compatibility passed. Strict typechecking passed. Drizzle generation
reported seven tables and **no schema changes**. All old expect assertions and protected-file
hashes are checked separately; only the journal's new entry is permitted in old migration metadata.

### Hosted checks and remaining work

DATABASE.md includes exact read-only object/default/column/inheritance audit SQL and the
operator-run direct migration / real-tier / restricted pooled-runtime checklist. It scans all
public objects, so unrelated provider findings must be classified rather than blindly revoked.
The local empty-database inventory was only an initial state, not hosted security evidence.
GitHub Actions for these changes and the fresh all-green hosted verification remain **unverified**.

Before Phase 4, verify this default-policy migration on the throwaway project; review new-table
inventory coverage and the public/shared-schema boundary; reconfirm the final project's region
and Data API setting; and run one complete hosted suite on the final revision. Sydney and the
prior user-confirmed disabled Data API remain historical evidence. Node password-timeout watch,
provider quota/accounting, production performance and recovery verification remain open.
Changes stay uncommitted for review. No push, tag or Phase 4 work is included.

Final safety evidence: all **225 existing assertion expressions** in the test files and changed
privilege contract remain present; all **11 protected files** retain their byte hashes, and the
four existing journal entries are unchanged with exactly one new entry. The scan covered
**108 tracked/new files**, found no credential patterns, and did not read private configuration.
.env and scratch evidence remain ignored and untracked. Node 22.20.0 imported both migration
modules without executing their CLI paths. Final Docker catalog checks found zero leftover
Dovetail fixture roles/schemas and zero administrator default-ACL rows. git diff --check passed.

### Hosted verification after user authorization — 2026-10-14

The user authorized hosted testing and reconfirmed that the Data API is disabled. This is
user-confirmed dashboard state, not an independent browser check. Only replacement Sydney
project **zciukyvizcytlxoezjfq** was contacted. Existing ignored configuration was loaded
privately; credentials were neither changed nor printed. The old project was not contacted.

The direct endpoint reported PostgreSQL **17.11** and TLS in use. Migration
**0004_provider_privilege_defaults** was applied through that endpoint in **7.61 seconds**
including its postchecks. It is now an applied migration and must remain immutable.
The ledger contains five entries. All **14 Dovetail objects** have zero forbidden
PUBLIC/anon/authenticated/service_role privileges; migration-owner defaults pass the new
policy check. RLS flags are unchanged on all eight tables, including the ledger, and public
accounts, sessions and logs remain empty. The actual restricted runtime still cannot create
schema objects, truncate accounts, delete logs or read the migration ledger.

The independent public-schema inventory also discovered **public.rls_auto_enable()**, a
provider RLS event-trigger function attached to **ensure_rls**. Its source limits its work to
public; the isolated schemas are outside that filter. Its existing seven effective/explicit
provider/PUBLIC exposure rows are unrelated to Dovetail and were preserved. No provider
function, event trigger or provider-role membership was changed by the production migration.

| Hosted check | Passed | Failed | Skipped | Duration |
| --- | ---: | ---: | ---: | --- |
| Complete real-Postgres tier, CI=true | 21 | 1 | 0 | 2,698.54 seconds (44.98 minutes) |
| Unchanged targeted diagnostic of the failure | 0 | 1 | 0 | 122.80 seconds |
| Restricted transaction-pooler checks | 11 | 0 | 0 | Separate smoke checks |
| Node 22.20.0 restricted pooled-query/digest smoke check | 1 | 0 | 0 | Separate smoke check |

These results are separate from the preceding all-green local unit/embedded/real results.
The diagnostic is not a retry used to claim a passing full run. Both hosted test commands
used the existing documented 600,000 ms allowance; CI and production maintenance timeouts
were unchanged. No test assertions or source were changed during verification.

The failing case is **real privilege audit: provider ACLs, columns, inheritance, drift and
mutation**. Its inheritance fixture attempts to modify the existing reserved anon role:
**PostgresError: "anon" is a reserved role, only superusers can modify it (42501)**.
The direct column-grant, default-drift and missing-revoke mutation assertions ran before
that fixture step. Its cleanup also attempts a reserved-role revoke, so cleanup needs to
preserve the original error and avoid a revoke when membership was never established.
The production hardening itself and the other 21 contracts passed; this is still **not an
all-green hosted regression run**.

All isolated test schemas and migration-owner roles were removed. Two empty
**dovetail_parent_... NOLOGIN** roles remain from the failed full and diagnostic fixtures.
They have no memberships, no owned/ACL dependencies and no LOGIN, superuser, CREATEDB or
CREATEROLE privileges. The hosted owner rejected their bounded removal with
**permission denied to drop role (42501)**. Their exact identities and inspection results
are retained privately in ignored .local/provider-hosted-final.json; provider-admin cleanup
is needed. No broader DROP OWNED, role escalation or project reset was attempted.
Future hosted fixture provisioning must retain cleanup authority before disposable creators
are dropped. A proposed separate fixture change uses disposable provider stand-ins for
membership/ownership/SET ROLE mutations while continuing to audit actual provider ACLs;
it must retain every assertion and pass local and hosted regressions before acceptance.
No such source change was made in this verification task.

The 11 pooler checks covered legacy-log upgrade; restricted LOGIN/client TLS requirements;
24 parameterized concurrent unprepared queries with no prepared statements; runtime denied
privileges; account creation and authenticated issuance; stored digests; default invalid
credential log silence; advisory-lock contention/release and nonblocking validation;
transaction rollback/lock release; anonymous capacity fallback without allocation; and
committed revocation visibility after reconnection. The pooler fixture schema was removed.
The backend SSL flag was false on the pooler's database connection; it is not a measurement
of the client-to-pooler TLS hop. Client URLs required sslmode=require.

The fresh budget reading was **12,132,879 database bytes** (12.13 decimal MB / 11.57 MiB),
**2.89%** of the 400 MiB application soft cap, with no pruning candidates. This includes
non-Dovetail database overhead. It is not a fresh dashboard quota comparison or a production
capacity/latency guarantee; the lengthy suite contains many network round trips.

The working-tree base was **807612fca04b624718b8ff71421de533527097f8**, with the uncommitted
hardening changes. The same 92-file code snapshot was used throughout, SHA-256
**98942063178b29ef0050b7a924f9d79b2d522a8bea7381cd2d458ffe11936bf4**.
Ignored evidence remains under .local/provider-hosted-*. No credentials appear in these
reports. The migration/default/private-object and pooled-runtime checks are verified;
**a fresh all-green hosted full run, fixture-role cleanup, Actions for this revision,
provider quota accounting, production-region/performance and recovery checks remain open**.
No commit, push, tag or Phase 4 work was performed.

### Hosted fixture repair — implementation and local verification, 2026-10-14

This follow-up preserves the failed hosted evidence above. Production source and the applied
0004 migration were not changed. The membership/ownership/SET ROLE cases now use unique
NOLOGIN child/parent roles. A test-only executor extends only the two known catalog privilege
queries with bound additional recipients; PUBLIC and all three actual provider roles remain
included. Object/column grants, defaults, repair and missing-revoke mutations still exercise
actual anon/authenticated/service_role ACLs. Production audit interfaces and recipient lists
remain fixed. The wrapper also covers migration-runner negative checks without replacing
its repair/default/remaining-exposure logic.

Fixture roles are created transactionally by the persistent administrator, registered by
name/OID, and delegated to the temporary creator only for test operations. A non-superuser
creator's automatic ADMIN grant is preserved rather than granted back to its grantor;
Supabase can represent ADMIN and SET authority in separate grantor rows. Effective options
are checked across those rows. No inherited application privileges are granted to the
cleanup administrator: independent connections and owner-only cleanup use explicit
transaction-local SET ROLE. Cleanup attempts every action, checks registered role identities,
removes dependents before creators, and preserves the original error with any cleanup errors
in an AggregateError. Existing provider/runtime roles are never registered for removal.

New coverage: five pure tests check additive/bound audit recipients, unchanged unrelated
SQL/counters and transaction wrapping, OID replacement protection, cleanup-only errors and
automatic ADMIN preservation. One physical-database contract in each database tier checks
atomic rollback after an injected authority-grant failure, effective cleanup permissions,
continued cleanup after a deliberate SQL error, and preservation of the original failure.
The original 103 unit / 11 embedded / 22 real cases remain present; seven cases were added.

| Final local mode | Unit passed / skipped / failed | Embedded passed / skipped / failed | Real passed / skipped / failed |
| --- | --- | --- | --- |
| Docker Postgres 17.11, CI=true | 108 / 0 / 0 | 12 / 0 / 0 | 23 / 0 / 0 |
| No database URLs or CI | 108 / 0 / 0 | 12 / 0 / 0 | 0 / 23 / 0 |

Final configured suite: **143 passed, zero skips/failures, 56.33 seconds**. No-database suite:
**120 passed, 23 explicit skips, zero failures, 24.38 seconds**. Strict typechecking passed.
Bun 1.3.14 / Node 22.20.0 compatibility passed in both local runs: bidirectional password
verification, optional-backend failure behavior and digest/CSRF agreement. Native Node
TypeScript imports also passed without executing migration/maintenance CLI paths.

The full local suite was rerun after each relevant fixture correction; no assertion,
existing deadline or retry policy was relaxed. Development diagnostics found PostgreSQL's
ADMIN-grant cycle restriction (0LP01) and owner-only schema/default cleanup requirements
(42501); both were fixture issues. The temporary schema/owner left by the cleanup diagnostic
were removed using bounded, identity/authority-checked operations. The latest targeted hosted
membership case passed with teardown in **168.11 seconds**; it is not substituted for the
complete hosted acceptance run recorded below.

A support-request template and exact read-only/guarded-removal SQL are now in DATABASE.md.
No request was sent. The two historical empty parent roles remain operator work until their
absence is confirmed; verification requires zero newly leaked fixture roles regardless.
The Data API setting remains user-confirmed. No browser, credential change, project reset,
commit, push, merge, tag or Phase 4 action is included.

Safety before hosted acceptance: all **59 protected production/configuration/migration files**
match the implementation-start baseline, including lockfile, snapshots, vectors, journal and
applied 0004 (SHA-256 **419610bb8ce193bdd99144dd1f5723b1978ca9359da74952bf3d144a8c6f5203**).
All **339 original expect expressions** across tracked TypeScript tests/contracts remain
present under AST comparison. The scan covered **112 tracked/new files** with no credential
findings; .env and .local remain ignored/untracked. This broader assertion count is separate
from the preceding report's changed-file subset count. git diff --check passed.

### Review files and proposed commits

All 18 changed/new files are listed below. These groups are proposals only; no files are
staged or committed. Publishing/Actions requires separate approval after review.

1. **Harden migration-owner defaults and object grants**
   - db/migrations/0004_provider_privilege_defaults.sql
   - db/migrations/meta/_journal.json
   - scripts/database-privileges.ts
   - scripts/migrate.ts
2. **Make privilege fixtures portable and cleanup reliable**
   - adapters/contract-tests/privileges.contract.ts
   - adapters/contract-tests/catalog-privileges.contract.ts
   - adapters/contract-tests/fixture-cleanup.contract.ts
   - tests/helpers/fixture-roles.ts
   - tests/helpers/postgres.ts
   - tests/helpers/privilege-audit.ts
   - tests/unit/fixture-cleanup.test.ts
   - tests/embedded/privileges.test.ts
   - tests/postgres/accounts.test.ts
   - tests/postgres/database.test.ts
   - tests/postgres/phase3.test.ts
3. **Record provider hardening and hosted verification**
   - docs/ARCHITECTURE.md
   - docs/DATABASE.md
   - docs/PHASE-3.5B.md

The SQL is the already-applied 0004 file from the preceding uncommitted hardening work; this
fixture follow-up did not edit it. No runtime adapter/schema/configuration source, earlier
migration/snapshot, vector or lockfile change is bundled into fixture repair. Ignored scratch
logs/baselines remain local and are excluded from these groups.

### Complete hosted acceptance — 2026-10-14

The complete real-Postgres run on the frozen final code passed **23 / 23**, with **zero
failures and zero skips**, on replacement project **zciukyvizcytlxoezjfq**, PostgreSQL
**17.11**. Bun reported **2,648.71 seconds (44.15 minutes)**; the surrounding evidence driver
measured 2,649.15 seconds. CI=true and the documented 600,000 ms per-test allowance were used.
This was one complete run, not an aggregation of targeted results. No source changed during
it and no retry/assertion/deadline adjustment was used to obtain it.

The branch remains **codex/provider-privilege-hardening**, based on
**807612fca04b624718b8ff71421de533527097f8**, with uncommitted changes. The exact 96-file code
snapshot SHA-256 is **01da2232f675660118175979e760acde923330017a277c036d43845661327153**.
Ignored evidence: .local/fixture-repair-hosted-full.log/json, the final catalog snapshot,
pool/Node smoke reports, safety baseline and development diagnostic logs. The preceding
21-pass/1-fail hosted run and diagnostic evidence remain historical records.

| Final verification | Passed | Skipped | Failed |
| --- | ---: | ---: | ---: |
| Local unit tier | 108 | 0 | 0 |
| Local embedded tier | 12 | 0 | 0 |
| Local real tier, CI=true | 23 | 0 | 0 |
| No-database unit + embedded | 120 | 0 | 0 |
| No-database real tier | 0 | 23 | 0 |
| Complete hosted real tier | 23 | 0 | 0 |
| Restricted pooled-runtime smoke checks | 11 | 0 | 0 |
| Node 22.20.0 pooled-query/digest smoke check | 1 | 0 | 0 |

The final read-only catalog checks passed: **14 Dovetail objects, zero forbidden grants**,
private migration-owner defaults, unchanged provider-role memberships, unchanged RLS,
five ledger entries, and zero public accounts/sessions/logs. Restricted runtime flags and
schema/truncation/log-deletion/ledger-read denials are unchanged. Provider event-trigger
function rls_auto_enable() and its seven unrelated effective/explicit exposure rows remain
untouched. The pooler fixture was removed and all transaction/advisory-lock/revocation checks
passed again. Native Node imports and local Bun/Node password/digest/CSRF compatibility passed.
Client TLS requirements were retained; the false pooler-to-database backend SSL flag is not
client-hop TLS evidence.

**Zero new fixture roles and zero fixture schemas remain.** The two historical parent roles
remain with their original OIDs and non-login/non-privileged flags. Their cleanup is still
unverified and requires the privileged assistance described in DATABASE.md; no request was
sent. A newly exposed teardown issue during development was recovered without a project
reset or touching application data. No new leftover objects are hidden by the baseline.

Fresh whole-database size: **12,170,931 bytes** (12.17 decimal MB / 11.61 MiB), **2.90%** of
the 400 MiB soft cap; the seven reported application tables/indexes occupy 208 KiB. There are
no current prune candidates. This is SQL-reported whole-database space, including overhead,
not a fresh dashboard/disk-quota comparison or a production performance/availability guarantee.
Data API disabling remains **user-confirmed**; no browser was used.

Current verification status: **fresh all-green hosted regression, restricted pooler behavior,
and direct-endpoint migration/default protection are verified on this snapshot**. Still open:
GitHub Actions for the uncommitted revision; removal of the two historical roles; provider
quota/dashboard accounting; production-region/performance and recovery checks; and the
deferred Node password-timeout watch. Final review files and proposed commit groups are
listed above. No commits, pushes, merges, tags or Phase 4 work were performed.

## Owner control and replacement-project preparation — 2026-10-14

The approved control hierarchy is developer/owner code and SQL, then IT dashboard with full
administrative data control, then configured admins and increasingly restricted roles. Existing
application guards remain unchanged; IT dashboard maintenance additions remain deferred.
The original orphan-role cause was temporary-creator removal without persistent ADMIN authority.
Postgres 17 requires CREATEROLE and ADMIN OPTION for non-superuser role deletion.

Owner tooling now provides check, probe, provision-runtime and preview-first receipt cleanup.
Role creation verifies ADMIN/SET/CREATEROLE before commit, preserves provider-issued grants
and avoids inherited application privileges. Runtime and privilege fixture creation share that
lifecycle. Receipts are persisted before provisioning commits in ignored .local/database-recovery.
Recovery verifies target/name/OID/ownership and dependencies, uses RESTRICT and does not adopt
pre-existing roles. A probe tests column/table/function edits and child deletion after creator
removal; the shared lifecycle contract proves non-superuser administrative deletion explicitly.
Runtime provisioning computes a SCRAM verifier with standard-library crypto, with no plaintext
password in DDL. Actual local password authentication passed; existing-role overwrite is refused.

| Local mode | Baseline unit / embedded / real passed | Final unit / embedded / real passed | Skipped | Failed | Duration |
| --- | --- | --- | --- | --- | --- |
| Docker Postgres 17, CI=true | 108 / 12 / 23 | 115 / 15 / 26 | 0 | 0 | 44.45s baseline; 77.07s final |
| No database configuration or CI | 108 / 12 / 0 | 115 / 15 / 0 | 23 baseline; 26 final | 0 | 21.80s baseline; 37.48s final |

All 143 pre-existing cases remain; seven unit and three cases in each database tier were added.
Strict typechecking and Node 22.20.0 compatibility passed: Bun/Node password verification,
missing optional backend, digest/CSRF agreement and native owner-module import without CLI
execution. No existing deadline, assertion or retry policy was relaxed. New network assertions
use the already-documented settle-before-assert pattern for Windows/Bun 1.3.14. Interrupted
development diagnostics are retained as evidence, not acceptance results.

Mutation verification removed persistent administrator authority preservation temporarily.
The physical lifecycle test failed with ConfigurationError: Owner control missing for
dovetail_owner_<fixture-id>: require CREATEROLE, ADMIN TRUE, SET TRUE, INHERIT FALSE before
provisioning commits. The source was restored byte-for-byte and the targeted test passed.
Three interrupted local fixtures were recovered using their receipts. Final local catalogs
contained zero Dovetail fixture schemas and zero Dovetail fixture roles.

The 56 protected files captured at the start (core/config/adapters, all migration SQL/metadata,
schema, vectors and bun.lock) remain byte-identical. Existing uncommitted provider-hardening
changes are preserved. Owner-tool code, fixture/test corrections, package script, placeholder
environment notes and documentation form the additional change; no dependencies are added.
.env and receipts remain ignored and untracked. The complete tree is scanned without printing
credentials; review includes git diff --check. No commit, push, tag or Phase 4 work is included.

### Replacement verification gate (historical preparation state)

A clean replacement project requires the user's dashboard creation and private new endpoints.
No authenticated Supabase provisioning tool is available; browser automation is not used.
This preparation note preceded the user-reported retirement of zciukyvizcytlxoezjfq. No agent
connection or deletion of that old project occurred. Its
23-pass hosted result and Data API confirmation remain historical evidence only. New-project
identity/version/TLS, owner probe, migrations, runtime provisioning, complete 26-case hosted
run, restricted pooler checks, budget and zero-leftover audit are unverified until actually run.
Actions for this uncommitted revision remains unverified. Production region/performance, quota
accounting, recovery/export deployment and the deferred Node password-timeout watch remain open.

Working branch: codex/provider-privilege-hardening; HEAD
807612fca04b624718b8ff71421de533527097f8. Final code fingerprint and detailed sanitized results
are retained in ignored owner-control evidence for comparison with hosted verification.

Owner-tool code fingerprint (99 source files): 08e88850b6dc9d4004788dbc6279abcd7da7c7081441b255cde8f54ab2ea3236.
The final configured acceptance run passed 156 cases in 77.07 seconds, after runtime provisioning
also gained an atomic check for forbidden effective privileges. This check refuses inherited
schema/database CREATE, protected truncation, log mutation, ledger access or switching into
the owner. It does not silently revoke unrelated global grants.

Additional files introduced by owner-control work: scripts/database-admin.ts,
adapters/contract-tests/owner-control.contract.ts and tests/unit/database-admin.test.ts.
Existing fixture roles/postgres helpers, runtime helper, privilege contract, embedded/real
entry points, package.json, .env.example and the existing README/database/architecture/retention
notes were updated. The earlier provider-hardening files remain in the same uncommitted tree.

### New-project setup evidence — kibwubxqbiciflunmfvd

The user retired zciukyvizcytlxoezjfq before providing the new private endpoints; no agent
connection or deletion of that old project occurred. Its two historical roles disappeared with
project retirement, user-reported; this is not a privileged role-cleanup verification.
The new Sydney project reports Postgres 17.11. The Data API is disabled, user-confirmed.
The saved db.<reference>.supabase.co owner/test URLs used port 6543; they were privately
corrected to direct port 5432 before connection. Pooler port remains 6543.

New-project preflight confirmed direct TLS, a non-superuser postgres administrator with
CREATEROLE, and no Dovetail objects/roles/schemas. The owner probe passed in 21.46 seconds,
including child deletion after temporary-creator removal; zero probe roles/schemas remained.
Existing migrations were applied unchanged, with five ledger entries and all 14 objects owned
by postgres. Provider and creating-owner default exposure were zero; all six Dovetail guards
were enabled. Runtime has no schema CREATE, protected truncation, log DELETE or ledger SELECT.
Owner runtime-role authority is ADMIN/SET with INHERIT FALSE. A new runtime password was
generated privately and only its pooled URL was stored in ignored .env; no old runtime secret
was reused. Accounts, sessions and logs remain empty in public.

Native Node 22.20.0 passed the new restricted pooled query, unprepared-parameter and Web Crypto
probe. The completed direct tier, failed pooler attempts and final recovery are recorded below.
Earlier-project results remain historical.


### Replacement-project final evidence — 2026-10-14

One complete hosted real-Postgres run passed **26 tests, zero failures and zero skips** on
kibwubxqbiciflunmfvd / PostgreSQL 17.11. Bun reported **3,153.58 seconds (52m 33.58s)**;
its evidence driver measured 3,153.67 seconds. CI=true and the documented 600,000 ms hosted
per-test allowance were used. This is a single run on the final source, not combined targeted
results. The 99-file code fingerprint remains
08e88850b6dc9d4004788dbc6279abcd7da7c7081441b255cde8f54ab2ea3236.
The base revision remains 807612fca04b624718b8ff71421de533527097f8; all follow-up work is uncommitted.

| Final check | Passed | Skipped | Failed / incomplete |
| --- | ---: | ---: | --- |
| Local unit | 115 | 0 | 0 |
| Local embedded | 15 | 0 | 0 |
| Local Postgres 17, CI=true | 26 | 0 | 0 |
| No-database unit + embedded | 130 | 0 | 0 |
| No-database real tier | 0 | 26 | 0 |
| Complete hosted direct real tier | 26 | 0 | 0 |
| First restricted-pooler attempt | 4 | 0 | 1 failed; 6 not reached |
| One explicitly authorized sequential pooler rerun | 2 | 0 | 1 failed; 8 not reached |
| Native Node 22.20.0 pooled-query/digest probe | 1 | 0 | 0 |

The first pooler attempt failed with CONNECT_TIMEOUT during the account/session step. Three
independent diagnostic connections subsequently passed; that did not establish a complete
pooler contract. The user authorized exactly one complete sequential rerun after the hosted
direct suite. That rerun passed legacy-log migration and restricted pooled LOGIN checks,
then failed with CONNECTION_CLOSED during the parameterized concurrent-query case. Its
driver elapsed time was 5,518.22 seconds, including the interrupted/background execution.
postgres.js also emitted a null socket.write error; teardown encountered direct connection
CONNECT_TIMEOUT and DNS ENOTFOUND errors. These observations do not establish a production
bug or a Supabase outage as the root cause. No assertions, production connection/maintenance
deadlines or retry policies were changed. At this checkpoint no third pooler run had been
started and later pooler lock/session/revocation checks were unverified. The user subsequently
authorized a fresh complete run, recorded below. The old
project's 11-pass pooler result is historical only. Client sslmode=require enforces encryption
for that connection; the reported false pooler-to-Postgres backend SSL flag describes a
different hop and is not evidence about the client connection or certificate verification.

After connectivity returned, the pending receipt was previewed and applied with the existing
owner cleanup command. It removed exactly its registered schema and owner role, without
privilege escalation, a database reset or provider assistance. The final read-only catalog
audit confirms **zero fixture roles and zero fixture schemas**, all 14 objects owned by
postgres, zero Dovetail provider/default exposures, all six guards enabled, RLS retained,
five migration ledger entries and no public application records. All three UID counters
remain zero. Persistent runtime-role administration is CREATEROLE/ADMIN/SET with INHERIT
FALSE; the runtime has no schema CREATE, account TRUNCATE, log DELETE or ledger SELECT.

The new project budget is **12,277,427 whole-database bytes**, **212,992 Dovetail table/index
bytes**, and **2.93%** of the 400 MiB soft budget. There are no current prune candidates.
This measurement includes current database overhead but does not establish dashboard quota
accounting, production growth, recovery capability or a guaranteed free allowance. No new
dashboard database-size comparison has been supplied. Data API disabling is user-confirmed.

Ignored evidence includes owner-control-hosted-full.log/json, hosted-pool-initial.json,
hosted-pool-sequential.json, hosted-node.json, hosted-recovery.json, hosted-final.json and
database-recovery receipts under .local. Initial failures are preserved alongside passes.

#### Still open

- Pooler acceptance was open at this checkpoint and is closed by the subsequent complete run
  below. The cause of the earlier interrupted connection failures remains unproven.
- Actual GitHub Actions for this uncommitted revision; local CI=true is not an Actions run.
- Production region/performance, dashboard quota comparison, export/recovery deployment and
  the deferred Node password-test timeout watch.

#### Review files and proposed commits

The complete uncommitted change comprises 26 files, including the earlier provider hardening.
No files are staged and no commit, push, merge, tag or Phase 4 work was performed. Proposed
groups are:

1. Provider default/object hardening: db/migrations/0004_provider_privilege_defaults.sql,
   db/migrations/meta/_journal.json, scripts/migrate.ts, scripts/database-privileges.ts.
2. Owner controls and fixtures: scripts/database-admin.ts, package.json,
   adapters/contract-tests/{privileges,catalog-privileges,fixture-cleanup,owner-control}.contract.ts,
   tests/helpers/{runtime,fixture-roles,postgres,privilege-audit}.ts,
   tests/unit/{database-admin,fixture-cleanup}.test.ts, tests/embedded/privileges.test.ts,
   tests/postgres/{accounts,database,phase3}.test.ts.
3. Setup and evidence: .env.example, README.md, docs/ARCHITECTURE.md, docs/DATABASE.md,
   docs/LOG-RETENTION.md and docs/PHASE-3.5B.md.

The 56 protected-file baseline, including the already-applied 0004, earlier SQL/snapshots,
policy vectors and bun.lock, remains byte-identical. No new dependencies were introduced.


### Complete replacement transaction-pooler acceptance — 2026-10-14

The user reported that the laptop had gone to sleep during the earlier verification and
explicitly authorized another full run. All **11 transaction-pooler checks passed in one run**,
with **zero failures, zero skips and no unexecuted checks**, against kibwubxqbiciflunmfvd,
PostgreSQL 17.11. Check execution took **179.82 seconds**; the process including setup and
successful fixture teardown exited 0 after **198.61 seconds (3m 18.61s)**. No production code,
assertion, connection/maintenance timeout or dependency changed. The 99-file source fingerprint
remains 08e88850b6dc9d4004788dbc6279abcd7da7c7081441b255cde8f54ab2ea3236.

This run verified:

1. Existing log rows upgrade to mandatory/legacy through direct migrations.
2. The actual pooled login is restricted and requires encrypted client connections.
3. Concurrent parameterized queries preserve their values with no prepared statements.
4. Runtime schema changes, protected truncation and log alteration are denied.
5. Account creation, authenticated session issuance and validation work through the pooler.
6. Stored sessions and audit references contain digests rather than bearer credentials.
7. Invalid ordinary credentials produce no audit rows by default.
8. Advisory locks contend/release on commit while fresh validation continues independently.
9. Transaction writes and advisory locks roll back correctly.
10. Guest-capacity fallback consumes no additional UID/session/visit row.
11. Committed revocation takes effect on next validation and after reconnection.

The subsequent read-only audit passed: **14 owner-controlled Dovetail objects, zero forbidden
Dovetail provider/default grants, all six guards enabled, RLS retained, restricted runtime
privileges and persistent owner ADMIN/SET authority without inheritance**. There are **zero
fixture roles and zero fixture schemas**, five ledger entries, no public application records
and zero values in all three UID counters. Data API disabling remains user-confirmed.

The fresh budget snapshot reports **12,203,699 whole-database bytes**, **212,992 application
table/index bytes** and **2.91%** of the 400 MiB soft cap, with no prune candidates. Snapshot
variation does not establish dashboard quota accounting or a guaranteed application allowance.

Evidence is preserved in ignored .local/owner-control-hosted-pool-awake.log/json,
owner-control-hosted-pool-awake-driver.json and owner-control-hosted-final-awake.json. Both
earlier failed attempts remain intact. Sleep is a plausible explanation for those failures,
but no operating-system event evidence was collected to establish their cause. This pass
establishes the complete pooler contract on this source revision; it is not a long-term
provider reliability or production-load guarantee.

The previous 26-pass hosted direct run and local 115-unit/15-embedded/26-real results apply
on the same source fingerprint. Actual Actions for this uncommitted revision, production
region/performance, dashboard quota comparison, export/recovery deployment and the deferred
Node password-test timeout watch remain open. No commit, push, tag or Phase 4 work was performed.


### Publication preparation — 2026-10-14

The user authorized logical commits, normal push, a PR into main and a normal merge only
after the required CI is green and review is complete. The first two publication commits
are f480e38 (migration-owner/provider privilege hardening) and 5d155a7 (owner/recovery tooling
and tests). Previously approved commits 295ebdb and 807612f remain in the branch history.
The repository remains private. Staging removed one extra blank line at the end of the new
fixture-role helper, and Git applies the existing LF text policy. These are formatting-only
changes; the hosted acceptance fingerprint above records the original verification bytes.
Earlier migration SQL, snapshots, policy vectors and bun.lock remain unchanged. Credentials
and receipts remain ignored. Actions for the publication revision is pending at this point.


### Actual publication CI — 2026-10-14

[PR #7](https://github.com/Siegfrid5/Dovetail/pull/7) publishes the approved grant/race follow-ups,
provider hardening and owner/recovery work. The private repository remains private.
The publication head c7ed140d29f41eb0d8769521abdce716ad6c2de9 passed both
[PR Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38567602365) and
[push Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38567553519).
The PR test job completed in 1m 32s on Linux with Postgres 17, pinned Bun 1.3.14 and Node 22.20.0.

| Actual PR CI check | Passed | Skipped | Failed |
| --- | ---: | ---: | ---: |
| Unit, including required Node compatibility | 115 | 0 | 0 |
| Embedded Postgres | 15 | 0 | 0 |
| Real Postgres service | 26 | 0 | 0 |

Strict typechecking, the TypeScript-only source inventory, frozen installation and native Node
TypeScript imports passed. CI explicitly passed Bun/Node password verification, missing
optional-backend behavior and Web Crypto digest/CSRF compatibility. No assertion, timeout,
retry or database requirement was loosened. Review found no blocking issue; CodeRabbit status
completed successfully with no inline review findings at this checkpoint.

The committed 99-file code fingerprint is
2b5b2090fd9bc9acea4a273da81c1f2a40c5707ae0229b104ded05a721d434bb.
The earlier hosted fingerprint describes the pre-publication Windows working-tree bytes.
Git LF normalization and the reviewed removal of one extra helper EOF blank line account
for formatting differences; protected migration SQL/history, policy vectors and bun.lock
remain byte-identical. Existing protected TypeScript Git blobs are unchanged from 807612f.

This documentation follow-up records the verified source CI. Its own final PR-head checks
must also pass before the authorized normal merge. Production region/performance, dashboard
quota comparison, deployed export/recovery and the Node password-timeout watch remain open.
