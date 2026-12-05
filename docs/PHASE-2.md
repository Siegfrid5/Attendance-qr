# Phase 2 review report

Implemented 2026-10-12 (Asia/Shanghai) in C:\dev\dovetail.
Branch: codex/phase-2-accounts. Accepted and verified in GitHub Actions. The implementation
is recorded in six logical commits, followed by a separate CI verification record.
The branch was pushed and opened as PR #1. Phase 3 has not started.

## Verified starting point

The branch starts at 21cfbb2d4ffd2881bd063e94782da6dd7ba52b6a. Phase 1 was green in GitHub Actions
at that exact branch point: [main run](https://github.com/Siegfrid5/Dovetail/actions/runs/38166127169).
The [Phase 1 tag run](https://github.com/Siegfrid5/Dovetail/actions/runs/38166324363) also passed.
These links record actual Phase 1 results. Separate Phase 2 GitHub results are recorded below.

## Implemented behavior and approved differences

- Accounts expose create/get/list/update/soft-delete. Actors and targets come from the database;
  input cannot supply hashes, UIDs, provenance or authentication bookkeeping. Results omit hashes.
- Usernames are trimmed with display casing retained; the new 0002 migration uniquely indexes
  lower(username), including deleted accounts. Existing collisions fail transactionally with a
  repair message. Phase 1 SQL/snapshots are untouched; only new metadata is appended.
  Unicode look-alike characters remain distinct.
- Account writes take a schema-scoped transaction advisory lock before reloading authority.
  Creation authorizes, validates, checks uniqueness/slots, hashes, allocates and inserts.
  Rejected creations roll back counters; committed UIDs stay immutable through role changes.
  This explicitly supersedes Phase 1's separate-allocation rule for service-created accounts.
  Standalone UID allocations retain their separately committed behavior and may leave gaps.
- Role grants and restricting admin subsets use exact module entries before wildcard entries.
  Validation rejects excess subset grants, identifying subset/module/action. Peer changes,
  password resets and deletion require both existing and proposed permissions within the actor's.
  Active and suspended admins occupy slots; deletion frees a slot, and restoration rechecks it.
- The pure evaluator and guards use sixteen centrally defined stable reason codes. Forty-eight
  language-neutral JSON vectors assert exact results, including malformed-input failures.
  Admin module view grants read every visibility; IT reads everything, while its seat remains
  protected. Members need grants even for their own posts, and only owners can mutate them.
  Cross-member reads require the creator's current member role and configured member UID prefix.
  View-only actors never mutate.
- Argon2id v19 uses 65,536 KiB, two iterations and parallelism one on both runtimes.
  The wrapper preserves password bytes, enforces the configurable length/UTF-8 limit, rejects
  malformed hashes and reports rehash needs. Node lazily loads optional @node-rs/argon2 2.2.2;
  Bun uses its native asynchronous API. Rehashing is reported, not performed automatically.
- Successful mutations, structured audits and session revocations commit together. Password,
  role, subset or status changes revoke existing sessions. Denial audits run separately after
  rollback; audit failures surface. Fields already match the future logger: actor UID, action,
  module, target UID, outcome, nullable session ID/IP and database timestamp.
  IT account reads are audited. Full logging, hooks, login and session lifecycle remain deferred.

Section-by-section specification differences are in [SPEC-DECISIONS.md](SPEC-DECISIONS.md);
interfaces and the exact reason-code list are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Local verification

Windows; Bun 1.3.14; Node 22.20.0; PGlite 0.5.8 / embedded Postgres 18.3;
Docker postgres:17 / Postgres 17.11. The optional container was recreated from this checkout,
is healthy on loopback port 5433, and contains only disposable test data with no source mount.

| Tier | TEST_DATABASE_URL + CI=true | Without URL / without CI |
| --- | --- | --- |
| Unit | 67 passed, 0 skipped, 0 failed | 67 passed, 0 skipped, 0 failed |
| Embedded | 5 passed, 0 skipped, 0 failed | 5 passed, 0 skipped, 0 failed |
| Real Postgres | 8 passed, 0 skipped, 0 failed | 0 passed, 8 explicitly skipped, 0 failed |
| Total | 80 passed, 0 skipped, 0 failed; 553 assertions | 72 passed, 8 skipped, 0 failed; 390 assertions |

The no-URL run printed the prominent real-Postgres skip warning. A separate negative probe
confirmed CI rejects a missing database URL; those expected failures are not suite failures.
Frozen-lockfile installation passed without changes. Drizzle regeneration reported no schema
changes; Node imported the adapter, account service and policy engine successfully. CI also
rejected a missing Node runtime in a separate expected-failure probe.

| Assertions | Unit | Embedded | Real Postgres |
| --- | --- | --- | --- |
| UID boundaries, config validation and import ownership | Yes | — | — |
| Exact role/action/reason vectors, ownership, visibility, wildcard/subset/delegation limits and immutable-prefix policy | Yes | — | — |
| Password lengths, UTF-8 preservation, malformed hashes and rehash detection | Yes | — | — |
| Bun-to-Node and Node-to-Bun verification; Bun without optional backend; actionable missing Node package error | Yes | — | — |
| Actual migrations, case-insensitive create/update/deleted-name uniqueness, conflicting upgrade rollback/history preservation | — | Yes | Yes |
| Restricted-role account service; provenance, IT protection, hierarchy, peer controls, soft deletion/restoration and slot checks | — | Yes | Yes |
| Denied/invalid creation leaves counters unchanged; successful allocation and immutable UID role changes | — | Yes | Yes |
| Structured audits, password/role/subset/status revocation, username-only session retention, injected audit-failure account/counter/session rollback | — | Yes | Yes |
| Runtime privilege/DDL/TRUNCATE denial, append-only logs, protected IT mutations and anonymous RLS (shared Phase 1 contracts) | — | Yes | Yes |
| Privileged bounded log-retention rollback/restoration | — | Yes | — |
| Independent-connection UID persistence; concurrent case-insensitive names and admin slot/promotion contention; counter rollback; queued actor-demotion race | — | — | Yes |

Node compatibility passed in both hash directions at identical costs. An isolated wrapper
copy verified Bun without the optional package and Node's clear missing-backend error.
A separate PATH-isolation probe passed Bun's two password tests with Node absent and explicitly
skipped the two compatibility probes. Node remains optional for native local testing; CI installs
22.20.0 and requires compatibility testing.

Five sequential operations after warmup measured median hash 85.1 ms and verify 87.6 ms locally.
Default hashing needs about 64 MiB per concurrent operation plus runtime overhead. These timings
do not predict serverless latency; deployment concurrency and memory/CPU limits must be measured.

## GitHub Actions verification

Verified 2026-10-12 (Asia/Shanghai), at implementation commit
68ff2ede8dbabdf69ad966621f694a90da15bea0. Both the
[PR run](https://github.com/Siegfrid5/Dovetail/actions/runs/38172466778) and
[branch push run](https://github.com/Siegfrid5/Dovetail/actions/runs/38172447883) passed on Linux.
The PR run tested the combined changes against main.

| Tier | Actual PR result |
| --- | --- |
| Unit | 67 passed |
| Embedded Postgres | 5 passed |
| Real Postgres, postgres:17 service | 8 passed |
| Total | 80 passed, 0 skipped, 0 failed; 553 assertions |

Node 22.20.0 was installed and both password compatibility/backend probes passed:
Bun-to-Node and Node-to-Bun verification, Bun without the optional package, and the actionable
missing Node package error. Frozen-lockfile installation and Node imports also passed.
Only Phase 2 GitHub Actions was cleared from the Unverified list; Supabase checks remain open.

## Carry forward

- The Phase 5 login flow must rehash a successfully verified password when the wrapper
  reports needsRehash, using the current password policy.
- Phase 5 must rate-limit denial audit rows to prevent log flooding.
- Account writes serialize hashing under the transaction advisory lock. If account-management
  throughput matters, evaluate finer locking while preserving atomic authority, slot, counter,
  audit and revocation checks.

## Unverified

- **Supabase runtime/direct endpoints:** no project exists yet. Verify unprepared pooled queries
  with prepare:false and migration execution through DATABASE_URL_DIRECT.
- **Actual Supabase transaction-pooler advisory locks:** local Postgres contention passed, but
  transaction-scoped account locks must be observed through the configured Supabase pooler.
- **Supabase major version and serverless hashing costs:** confirm the project's server_version
  matches the major-17 Docker/CI target and measure costs on the chosen deployment host.

Update these items only after recording actual results.

## File inventory

New files:

- Accounts: core/accounts/account.model.js, core/accounts/account.service.js.
- Password boundary/facade: core/lib/password.js, core/auth/password.js.
- Policy: core/rbac/reason-codes.js, policy-engine.js, guards.js, ownership.js,
  member-visibility.js.
- Migration: db/migrations/0002_username_case_insensitive.sql and meta/0002_snapshot.json.
- Shared contracts: adapters/contract-tests/accounts.contract.js and
  username-migration.contract.js.
- Tests: tests/helpers/runtime.js, tests/embedded/accounts.test.js,
  tests/postgres/accounts.test.js, tests/unit/password.test.js, permissions.test.js,
  rbac.test.js and tests/vectors/policy.json.
- This report: docs/PHASE-2.md. No other new Markdown documents were added.

Updated files:

- .github/workflows/test.yml, package.json, bun.lock.
- adapters/database/postgres.adapter.js; config/roles.config.js and permissions.config.js.
- core/errors/index.js, core/lib/validate.js, db/schema/index.js,
  db/migrations/meta/_journal.json.
- tests/helpers/embedded.js and tests/unit/import-boundaries.test.js.
- README.md; docs/ARCHITECTURE.md, DATABASE.md, DEPENDENCIES.md, PHASE-1.md,
  SPEC-DECISIONS.md and UID-SYSTEM.md.

## Safety and scope

The hashed UID and SQLite adapters remain explicit throwing stubs with no partial logic.
.env, dependencies, local database/data and diagnostics remain ignored; only .env.example is
tracked. bun.lock is tracked and included in the Phase 2 commits. Secret-pattern review found
only documented placeholders and clearly local/CI test fixtures, with no real credentials.
No source Docker mounts, database files or diagnostic output were added. Migration-history
checks and git diff --check passed; the index is empty. Test schemas/created roles were cleaned up.
The branch point remains unchanged. Account administration intentionally serializes writes,
including hashing; greater management throughput may need finer locking later.
