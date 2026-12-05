# Phase 3 review report

Implemented in C:\dev\dovetail on codex/phase-3-sessions-logging. The original seven commits were pushed to PR #3 and passed CI. Supabase verification
follow-ups described below are being finalized on codex/phase-3-supabase-hardening.
The verified main merge is tagged phase-3; this tag excludes the follow-ups. Phase 4 has not started.

## Verified branch point

407e10bb81468698e2198e9681c84ba4e6eea6d5 is both the Phase 2 tag and the branch point.
[Phase 2 tag CI](https://github.com/Siegfrid5/Dovetail/actions/runs/38172975773) completed
successfully at that exact SHA. This verifies the Phase 2 branch point; Phase 3 CI and subsequent Supabase checks are recorded separately below.

## Implemented behavior and tradeoffs

- Web Crypto creates 256-bit canonical base64url bearer tokens. Database session IDs and
  audit references are SHA-256 digests. Tokens, password hashes, CSRF tokens and session
  secrets are excluded from audit data. Authenticated issuance is an internal trusted API
  receiving the server-verified password-hash snapshot; it is not a public login endpoint.
- Issuance/account-wide revocation share the existing schema-scoped advisory lock. Fresh
  validation is one non-locking READ COMMITTED statement joining session/account state.
  The production transaction wrapper explicitly selects READ COMMITTED, independent of
  connection defaults; the embedded test adapter does the same.
  No account or session row lock is acquired on fresh validation. This avoids lock-induced
  row writes and allows independent connections to validate the same session concurrently.
- A revocation/status/role change committed before the validation statement starts affects
  that validation. Changes committed during its snapshot may affect the next one. Validation
  is not a lifetime authorization lease: account/mutation services still reload authority.
  No session-cached grants are used; redeployed server grants apply to existing sessions.
- Touches default to once per 60 seconds. Only the due path locks account FOR SHARE, then
  session FOR UPDATE, and rechecks current time/state after waiting before a guarded update.
  This prevents revival of revoked or expired sessions. Absolute expiry never extends.
  Idle expiry can be up to one touch window earlier than an exact last-request calculation.
  The adapter's one-connection default still serializes work within that one application
  pool; database overlap tests use independent connections.
- Guest caps count only live, unrevoked guest sessions. Free/standard limits are 5,000/50,000.
  Issuance cleans at most 50 expired/revoked guest rows opportunistically, with no cleanup
  audit row. UID/session/selected visit insertion is atomic and rolls back on audit failure.
- At capacity, anonymous is the default: public GET/HEAD handlers receive actor:null,
  session:null, no UID/token/CSRF token/cookie/visit row. Protected requests never inherit
  this fallback. deny instead raises GuestCapacityError. Invalid supplied credentials fail
  closed. Anonymous fallback does not provide authenticated cookie-mode CSRF protection.
- __Host-dovetail_session is Secure/HttpOnly, Path=/, no Domain, SameSite=Lax. The explicit
  insecure development exception requires mode:development, http://localhost and the
  non-prefixed dovetail_session name; production rejects it.
- Cookie-mode unsafe authenticated requests require session-bound HMAC CSRF using a
  canonical 32-byte base64url SESSION_SECRET. Header-only credentials do not use cookie
  CSRF. Duplicate/mixed credentials are rejected. Hosting code supplies trusted client IP.
- Logger transactions preserve Phase 2 account audit/revocation rollback guarantees and
  dispatch immutable hooks only after commit. Per-hook timeout overrides default to 1,000 ms.
  Failures/timeouts report sanitized identifiers and continue; late redirects are ignored.
  Diagnostics default to a sanitized console warning; custom reporters cannot change success.
  AbortSignal is cooperative. Synchronous blocking callbacks cannot be preempted in-process.
- Local redirects start with exactly one slash and resolve to the same origin. Schemes,
  backslashes, raw controls/newlines, malformed escapes and encoded slash/backslash/percent/
  controls are rejected. Query/fragment and ordinary UTF-8 encoded paths remain supported.
- Mandatory classification overrides limitable policies for IT and fixed mutation/auth
  events. Ordinary password failures are limitable at 100% sampling with 180-day free/
  standard retention. Ordinary invalid/expired session failures are silent by default in
  every profile, with independent enable/sampling settings. Repeated requests against a
  locked account are not new lockout transitions. Full login/lockout routes remain Phase 5.
- Opportunistic cleanup emits no event. Explicit host session cleanup and privileged log
  retention emit mandatory maintenance events for nonempty batches. Retention operates on
  limitable rows only, with batch 100/max 500, lock timeout 250 ms and statement timeout 1 s.
  Its guard changes/deletion/audit roll back together. No retention scheduler or web route
  was added. Runtime credentials cannot execute the privileged log procedure.

## Configuration and phase ownership

Limits are profiles plus known-key per-value overrides in config/limits.config.js.
Unknown keys, unsafe ranges, disabled/sampled/capped/pruned mandatory logging, missing
mandatory post actions and invalid cookie exceptions fail startup validation.

| Setting | Free | Standard | Unbounded |
| --- | --- | --- | --- |
| Database soft cap | 400 MiB | 8 GiB | None |
| Live guest cap / capacity policy | 5,000 / anonymous | 50,000 / anonymous | None / anonymous |
| Guest sampling | 10% | 100% | 100% |
| Guest/read/denial retention | 30 days | 90 days | Indefinite |
| Password failures | 100%, 180 days | 100%, 180 days | 100%, indefinite |
| Session validation failures | Disabled | Disabled | Disabled |
| Mandatory events | Always, indefinite | Always, indefinite | Always, indefinite |
| Request allowance (Phase 5) | 120/key/60 sec | 600/key/60 sec | No cap |
| File size / quota (Phase 4) | 10 MiB / 400 MiB | 50 MiB / 10 GiB | No volume cap |
| Version depth (Phase 4) | 20 | 100 | Unlimited |

Phase 3 enforces classes, guest sampling/caps, session cleanup, privileged retention and size
reporting. Request/event window rate caps are defined but not yet enforced. Phase 4 owns
storage quotas, abandoned uploads after 24 hours and version-depth enforcement. Limits
never change atomic mutation/audit guarantees or relax file/security validation.

## Local verification

Windows; Bun 1.3.14; Node 22.20.0; PGlite 0.5.8 / embedded Postgres 18.3;
Docker Postgres 17.11 from postgres:17, loopback port 5433. These are local executions,
including CI=true enforcement, not actual Phase 3 GitHub Actions results.

| Tier | TEST_DATABASE_URL + CI=true | Without URL / without CI |
| --- | --- | --- |
| Unit | 95 passed, 0 skipped, 0 failed | 95 passed, 0 skipped, 0 failed |
| Embedded Postgres | 7 passed, 0 skipped, 0 failed | 7 passed, 0 skipped, 0 failed |
| Real Postgres | 18 passed, 0 skipped, 0 failed | 0 passed, 18 explicitly skipped, 0 failed |
| Total | 120 passed, 0 skipped, 0 failed; 913 assertions | 102 passed, 18 skipped, 0 failed; 624 assertions |

The native run printed the prominent real-Postgres warning. Separate expected-failure probes
confirmed CI and test:db reject a missing database URL. These probes are not suite failures.
Frozen-lockfile installation passed with no lock changes. Drizzle regeneration reported no
schema changes. Node imported the session manager, bridge, logger and maintenance module.
Bun/Node password tests passed in both directions with the optional-backend checks; their
Web Crypto digests/HMAC results also agree. The later Phase 3 Linux/Actions result is recorded separately below.

| Assertions | Unit | Embedded | Real Postgres |
| --- | --- | --- | --- |
| Limits/mandatory protection, token/CSRF/cookie rules, redirects, hooks and anonymous public restrictions | Yes | - | - |
| Bun/Node password and Web Crypto compatibility; import boundaries | Yes | - | - |
| Actual migrations and existing Phase 1/2 account, IT, append-only, RLS and runtime privilege contracts | - | Yes | Yes |
| Guest live caps, opportunistic cleanup with zero mandatory rows, silent invalid/expired ordinary credentials, optional failure logging | - | Yes | Yes |
| Expiry/touch boundaries, password-snapshot and normal/IT channel checks, authoritative status/role, revoke/revokeAll and account-change revocation | - | Yes | Yes |
| Guest counter/session/visit rollback and authenticated issuance/replacement/revoke/revokeAll audit-failure rollback | - | Yes | Yes |
| Bounded retention, mandatory preservation, maintenance audit rollback, guard restoration and budget candidate ordering | - | Yes | Yes |
| Held advisory/account/session locks do not block fresh validation; same-session validations overlap | - | - | Yes |
| Committed changes affect next validation; queued touches cannot revive revoked/expired sessions; suspension and password-reset issuance races | - | - | Yes |
| Concurrent guest cap and reconnect persistence; short retention lock/statement timeouts and release of blocked inserts | - | - | Yes |

All real runs used isolated schemas and cleaned them up; no Dovetail test schemas remained.
No existing application schema or data was reset.

## Actual CI and Supabase verification follow-up

The original Phase 3 commit **c373286209921ee0b35fdc70d91ad26830a7b473** passed
[PR GitHub Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38180120119)
and its [push run](https://github.com/Siegfrid5/Dovetail/actions/runs/38180102441).
Linux CI passed 95 unit, 7 embedded and 18 real-Postgres tests, with no skips/failures;
Node 22.20.0 compatibility and import checks passed. This is evidence for that commit,
not the uncommitted fixture/documentation changes made during the following checks.

On **2026-10-13**, the original throwaway Supabase project **fxozlkeschgkbxlaksbu**
in ap-southeast-2 reported **Postgres 17.11**. The following results and size measurements
belong to that project; it has since been replaced for further testing.
All four checked-in migrations applied through the direct URL over TLS. An isolated upgrade
fixture also proved an existing log row becomes mandatory/legacy after migration 0003.

| Execution | Passed | Failed | Scope / qualification |
| --- | ---: | ---: | --- |
| Original hosted real tier, default 30-second deadline | 0 | 18 | All timed out; 12 inter-test errors included missing SET ROLE permission and cleanup overlap |
| Adjusted hosted full real tier, 300-second deadline | 16 | 2 | Large account contract timed out; maintenance observer missed a brief DELETE window |
| Targeted account rerun, 600-second deadline | 1 | 0 | Same account assertions; completed in 304.7 seconds; other account cases filtered |
| Targeted maintenance rerun | 1 | 0 | Deterministic test barrier; real 1-second statement timeout, rollback/guard restoration and blocked-insert release asserted; other cases filtered |
| Restricted-login pooled checks | 11 | 0 | Additional endpoint/locking/credential checks, not 11 extra suite tests |
| Local unit + embedded after fixture changes | 102 | 0 | 95 unit + 7 embedded; Bun/Node hash and Web Crypto checks included |
| Node 22.20.0 actual pooled probe | 1 | 0 | Read-only adapter parameters, no prepared statements, session-digest helper |

All **18 unique real-tier cases passed across the full run and targeted reruns**, with no
configured database skips. There has not been a fresh single all-green full hosted run at
the final follow-up diff, nor an Actions run for that diff. Filtered targeted cases are not
additional coverage: the other 16 cases were already exercised in the full run.
The optional Docker regression attempt could not connect because Desktop's Linux engine
was not running; its 18 connection failures do not verify that tier. No Docker dependency
was added and no Docker troubleshooting was needed for these Supabase checks.

Hosted test setup required explicit SET membership for roles created by the fixtures;
CREATEROLE alone did not permit SET ROLE under the non-superuser owner. The helper grants
SET without INHERIT only on newly created roles. Existing roles/credentials are not reset.
A configurable TEST_DATABASE_TIMEOUT_MS keeps CI's 30,000 ms default and permits up to
600,000 ms for hosted runs. Longer progress-observation windows still require validation to
complete before held locks are released. The maintenance test uses a test-only barrier after
guard disable instead of polling for a fleeting DELETE; production retention code/timeouts
are unchanged. Small adapter execute samples were 3369 ms cold, then 1271/1267/1266 ms.
These are local-client round trips, not a deployment latency benchmark.

Supabase's default privileges granted anon/authenticated/service_role access to new public
Dovetail tables, including the migration ledger. Owner provisioning revoked these grants
only on Dovetail tables/ledger/sequences, plus PUBLIC schema CREATE; provider-managed tables
and provider default privileges were left alone. DATABASE.md now includes the required
inspection/revocation step, which must be repeated when later migrations create objects.

A separate restricted LOGIN role was provisioned; its pooled URL is saved only in Git-ignored
.env alongside the separate direct-owner URL. It has no superuser, CREATEDB, CREATEROLE,
INHERIT or BYPASSRLS capability. Final checks deny public-schema CREATE, account TRUNCATE,
log DELETE and migration-ledger SELECT; provider grants remaining on Dovetail tables: zero.
Both endpoint URLs require client TLS. The pooled pg_stat_ssl flag was false: it describes
the pooler-to-Postgres backend hop, rather than the client's TLS handshake.

The 11 pooled checks verified actual restricted authentication, prepare:false parameters
and no named prepared statements, queued parameter isolation, runtime privilege denial,
account/authenticated-session creation, digest-only session/audit references, silent invalid
credentials, advisory-lock contention and release on commit/rollback, fresh validation while
the lock is held, guest-capacity fallback, and revocation visibility after reconnection.
[Supabase's Postgres.js guidance](https://supabase.com/docs/guides/database/postgres-js)
warns about query pipelining in transaction mode. These checks exercised awaited adapter
queries and concurrent independent transactions, not arbitrary raw-driver pipelining.

Original-project final current-database size: **12,244,659 bytes** (about 12.24 MB / 11.68 MiB),
**2.92%** of the 419,430,400-byte soft cap; overBudget:false. The seven Dovetail table/index
relations total **212,992 bytes**. The user-reported dashboard metric was disk space used
0.03 GB, with 2 GB provisioned. Disk space and current-database size are different metrics;
the dashboard's database quota/accounting equivalence remains unverified.

[Supabase status](https://status.supabase.com/) listed Realtime latency and Edge Function
degradation during testing, consistent with the supplied screenshot. These components were
not invoked by the SQL checks. No causal attribution to the SQL failures or round-trip times
was established; clean-health deployment performance still needs measurement.

All isolated verification schemas and anonymous probe roles were removed. Public accounts,
sessions and logs remain empty; the four-migration ledger and restricted runtime login remain
for inspection. No IT bootstrap or application routes were added. No secret values were
printed or placed in tracked files. Application source, earlier SQL/snapshots and bun.lock
are unchanged by this follow-up.

These original-project observations are preserved as historical evidence. The replacement
project verification and automated hardening are recorded separately below.

## Replacement project and automated grant protection

The follow-up branch starts at **23e59010800dbe45f54a1a808743b8da43dfce07**, the Phase 3
main merge with [green Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38180384207).
The annotated `phase-3` tag points to that verified merge and was pushed before this
follow-up. It does not claim verification of the new hardening or test-fixture changes.

The replacement project **zciukyvizcytlxoezjfq** is also Sydney (ap-southeast-2).
Its direct endpoint reported **17.11** over TLS and no existing Dovetail objects or runtime
role before provisioning. Owner URLs initially supplied with the transaction-pooler endpoint
were corrected to the project's direct endpoint; the pooler hostname came from that supplied
Connect template. No previous project credentials were reused for the runtime login.
All four migrations and automated hardening applied through the direct connection.
The user confirmed the replacement Data API is disabled; this is user-confirmed dashboard
configuration, not an agent-observed dashboard result. Browser automation stopped at sign-in.

The runner hardens all inventoried Dovetail tables/sequences/trigger functions and the
migration ledger inside its transaction, even with no pending migrations. It revokes PUBLIC
and existing provider-role grants while preserving runtime and unrelated object grants.
Provider objects/default privileges and earlier SQL/snapshots are unchanged. The shared
contract simulates provider defaults, asserts complete inventory, ledger isolation, repeated
repair and rollback, then exercises runtime counter/log operations after another repair.

Local Windows/Bun 1.3.14/Node 22.20.0 verification: **95 unit and 8 embedded tests passed**,
zero skips/failures, 103 total in 16.81 seconds. The embedded total includes the new grant
contract. Bun/Node password compatibility and Web Crypto checks passed in the unit tier.
The complete no-database run passed the same 103 tests, explicitly skipped all 19 real
cases, and failed none (35.78 seconds). Automatic .env loading was disabled for that run.
All **11 restricted pooled-login checks passed** on the replacement project; their isolated
schema was removed. Node **22.20.0** separately passed a real pooled parameter query with
no named prepared statements and Web Crypto digest generation.
The single complete hosted real tier passed **19/19**, with zero skips/failures and
309 assertions in **1,886.75 seconds** (31 minutes 27 seconds), with CI=true and a
600-second per-test deadline. This includes all earlier account/session concurrency cases
and the new grant contract on the final source. No application/test source changed after
this run; subsequent edits only completed documentation. Unlike the original project's
separate reruns, this is one complete all-green hosted execution.

| Final follow-up tier | Passed | Skipped | Failed |
| --- | ---: | ---: | ---: |
| Unit, including Bun/Node compatibility | 95 | 0 | 0 |
| Embedded Postgres, including grant hardening | 8 | 0 | 0 |
| Hosted real Postgres, one complete run | 19 | 0 | 0 |
| Combined tier results | 122 | 0 | 0 |

These are local Windows executions against embedded/Supabase databases, not Actions.
The two expected-failure probes confirmed CI mode and test:db reject missing URLs; they
are separate checks, not suite failures. The no-URL suite explicitly skipped all 19 real
cases and passed 103 unit/embedded cases with 642 assertions. The combined tested tiers
contain 951 assertions. The 11 pooled checks and one Node pooled probe are additional
verification, not extra regular-suite tests.

The direct migration CLI also succeeded with no pending migrations, reapplying hardening.
Final replacement database size: **12,195,507 bytes** (12.20 MB / 11.63 MiB), **2.91%** of
the 419,430,400-byte soft budget, overBudget:false. The seven app table/index relations
total **212,992 bytes**; the ledger and other schemas remain included in whole-database
usage. This nearly empty test database is not a traffic forecast or provider-quota claim.
There were **zero remaining isolated test schemas** and zero public accounts, sessions or
logs. The four-migration ledger and fresh restricted LOGIN remain for review. Runtime
schema CREATE, account TRUNCATE, log DELETE and ledger SELECT are all denied; PUBLIC and
provider-role grants on inventoried tables/sequences/functions are zero.

The Git safety scan covered 101 tracked/unignored text files and found no entered database
or application secrets, access-token candidates or private keys. Only existing tracked
files changed; .env and .local are ignored, bun.lock remains tracked and unchanged.
Migration history, dependencies, core services and production retention timeouts remain
unchanged. The new runner/helper and grant assertions are the production/test additions.

This report records verification before the follow-up commits/push. The follow-up PR's
required Actions checks are the authoritative result for the committed code; they must
be green before merging. Their result will be recorded in the PR and completion report.
Original Phase 3 Actions evidence and the tagged merge are recorded above. Phase 4 remains
deferred, and the follow-up PR will be left unmerged for review.

## Size budgets and growth

The soft cap reports whole-database bytes plus Dovetail table/index totals. Whole-database
usage includes schemas outside Dovetail; its relationship to Supabase billing/dashboard
metrics is unverified. Exceeding the cap reports overBudget:true and utilization, without
blocking writes, discarding audits or automatically deleting anything. Operators review
limitable logs, expired/revoked sessions and old versions, in that priority order.

The supplied assumptions (about 500 MB database, 500 MB to 1 GB file storage, 5 GB egress,
pause after roughly a week inactive) are unverified against the current pricing page and
an actual project. 400 MiB is 419,430,400 bytes; both free database and storage budgets
require measurement on the real project and are not guarantees of available capacity.
The [Supabase pricing page](https://supabase.com/pricing) is a verification reference, not
evidence that these assumptions currently apply.

A disposable Postgres 17 fixture measured average pg_column_size values: guest session
168 bytes, account session 176 bytes, guest-visit row 217 bytes, authenticated-issuance row
210 bytes and IT account-creation row 132 bytes. This excludes indexes/page slack/dead tuples.
For 100 guest sessions plus one account session, the session relation occupied 57,344 table
bytes + 65,536 index bytes = 122,880 bytes. For 102 logs, the log relation occupied 57,344
+ 49,152 = 106,496 bytes. Small-table page allocation makes these totals unsuitable as a
linear per-row forecast. The disposable test database was 9,475,763 bytes at measurement;
that is not an empty Supabase project's baseline.

Illustrative tuple-only growth at 1,000 new guest sessions/day: about 168,000 session bytes
per day before cleanup, plus about 21,700 guest-log bytes/day at 10% sampling. Thirty days
of sampled guest logs would be about 651,000 bytes before indexes/MVCC overhead. Five
thousand live guest-session tuples are about 840,000 bytes, not their full relation size.
At 1,000 mandatory auth events/day and 210 bytes/event, raw log growth is about 76.65 MB/year
before overhead, indefinitely. Real payload lengths, traffic and provider accounting vary.

Deletion does not guarantee immediate physical size reduction. Normal vacuum mainly makes
space reusable; this command does not run VACUUM FULL or table rewrites. See
[PostgreSQL vacuuming](https://www.postgresql.org/docs/17/routine-vacuuming.html).

Cookieless bots can attempt a fresh guest session on every request. Sampling reduces visit
rows; live caps bound live sessions, not all historical rows. Opportunistic cleanup and
host maintenance reclaim expired rows. At cap, anonymous public reads create neither a
session nor a visit row. Failed passwords remain unsuppressed until Phase 5 rate limiting;
enabling per-request session-failure logging also risks database growth. Mandatory events
remain indefinite, so legitimate activity and IT-targeted abuse still require capacity
planning and host/request defenses.

## Approved specification differences

- Section 7: guest-service allocation joins the session/visit transaction; failed issuance
  rolls back its counter. Standalone UID allocations still commit independently and allow
  gaps. At capacity, explicitly public requests can have no guest UID/session.
- Sections 8-10: ordinary password failures are limitable, ordinary session failures default
  silent, guest visits are sampled once per session, and opportunistic cleanup is unaudited.
  IT, successful auth, lockout transitions and mutations remain mandatory. Supported retention
  only deletes limitable rows. This supersedes earlier always-on/all-indefinite auth logging.
- Section 10: fresh validation uses a statement snapshot rather than row locks; due touches
  recheck after ordered row locks. Cookie defaults use the __Host- prefix with an explicit
  localhost development exception. Login endpoint rate limiting remains Phase 5.
- Configuration: limits.config.js adds profiles without making transactional guarantees
  configurable. Storage/version and request controls are declared for their owning phases.
- Database: only 0003_phase3_sessions_logging.sql and its snapshot/journal entry are new.
  Earlier SQL/snapshots are untouched; old audit rows receive mandatory/legacy defaults.
- Structure: core/session follows the specified singular directory and database store;
  portable token/CSRF helpers share its tokens.js. No memory/Redis store or new dependency.
  Logger/bridge remain transport-independent; Hono and full login paths stay Phase 5.

## Known gaps

- Mandatory logs are retained indefinitely. Continued activity will eventually exceed a
  free-tier database, even when limitable logs are pruned. The deferred export toolkit needs
  an **IT-run export-then-prune path for old mandatory rows**, verifying the export before
  deletion and recording what was exported (export reference, row range/count and integrity
  digest). This is deferred work, not an exception implemented by the current retention
  command: mandatory rows remain protected and are never automatically pruned.
- The adapter's default pool size of one is intended for serverless instances. Long-running
  servers should raise the adapter factory's `max` setting within database/pooler connection
  limits and measure concurrent load. The [README pool setting](../README.md#database-connection-pool)
  documents the option for both Postgres and Supabase adapters. A single connection still
  serializes requests within that application instance despite non-locking validation.

## Carry forward to Phase 5

- Login and its CSRF protection **must work without a guest session**, including when the
  live guest cap is reached. Use an explicit pre-authentication CSRF design; do not disable
  CSRF or require a tracked guest as a prerequisite for sign-in.
- Rehash a verified password when needsRehash reports it.
- Implement denial/password-failure and guest-creation rate limiting. Use one row per
  trusted key per coarse window, one upsert, and aggressive pruning; never one row/request.
  Host firewalls are the first defense. Mandatory event insertion itself is never capped.
- Add Origin or Sec-Fetch-Site verification for cookie-mode unsafe requests.
- Hosting adapters derive trusted IP from the platform's configured forwarding header.
- Account writes still serialize hashing under the advisory lock; consider finer locking
  if management throughput requires it. Invalid credentials and capacity errors need HTTP
  mapping; internal issuance/revokeAll APIs must never accept client authority claims.

## Unverified

- Arbitrary raw Postgres.js query pipelining through the transaction pooler; tested scope is
  the current awaited adapter/service path and independent transactions.
- Supabase dashboard database-quota accounting versus pg_database_size, real storage/egress
  quotas and pause behavior, the 400 MiB budgets under traffic, and hosting memory/CPU costs.
- Deployment performance after the reported Realtime/Edge incidents are fully recovered.

Direct migrations, actual pooled runtime queries/transaction advisory locks, the complete
real-tier suite and Postgres 17.11 are verified on the replacement project above. Do not
extend those results to other projects, hosting adapters or deferred application routes.

## Files and safety

New files: limits config; core/session manager, cookies, tokens and stores/database;
core/logging logger, hooks and bridge; migration 0003 plus snapshot; host maintenance script;
shared session/maintenance contracts and unit/embedded/real tests; this report.
Existing config/schema/account service/CI/package scripts and useful docs were updated.
Safety scan examined 101 text files outside dependencies/Git internals and found no real
credential patterns. Matching connection URIs were documented placeholders or throwaway
local/CI fixtures. Only .env.example is versioned; real credentials are kept in ignored .env. No application
data, credential file or diagnostics are added to Git. bun.lock remains tracked and unchanged. git diff --check passed;
earlier SQL/snapshots match the verified branch point. Phase 3 is accepted pending CI and
recorded in logical commits; the original baseline was pushed and passed CI. The original Phase 3 merge was tagged separately; follow-up review/CI status is recorded
in the replacement-project section above.
No new runtime dependencies or extra Markdown documents beyond this report were added.

Exact new-file inventory:

- adapters/contract-tests/maintenance.contract.js
- adapters/contract-tests/sessions.contract.js
- config/limits.config.js
- core/logging/hooks.js
- core/logging/logger.js
- core/logging/session-bridge.js
- core/session/cookies.js
- core/session/session-manager.js
- core/session/stores/database.js
- core/session/tokens.js
- db/migrations/0003_phase3_sessions_logging.sql
- db/migrations/meta/0003_snapshot.json
- docs/PHASE-3.md
- scripts/maintenance.js
- tests/embedded/phase3.test.js
- tests/postgres/phase3.test.js
- tests/unit/phase3.test.js

Exact updated-file inventory:

- .env.example
- .github/workflows/test.yml
- README.md
- adapters/contract-tests/username-migration.contract.js
- config/logging.config.js
- config/session.config.js
- core/accounts/account.service.js
- core/errors/index.js
- core/lib/db.js
- core/lib/validate.js
- db/migrations/meta/_journal.json
- db/schema/index.js
- docs/ARCHITECTURE.md
- docs/DATABASE.md
- docs/DEPENDENCIES.md
- docs/LOG-RETENTION.md
- docs/SPEC-DECISIONS.md
- docs/UID-SYSTEM.md
- dovetail.config.js
- package.json
- tests/helpers/embedded.js
- tests/unit/config.test.js
