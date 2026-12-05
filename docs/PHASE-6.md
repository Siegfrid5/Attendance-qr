# Phase 6 — Deployment readiness, demo setup and IT recovery

## Branch point and scope

Implemented in C:\dev\dovetail on codex/phase-6-deployment-recovery, based on
**e1595f0478a363b214a4f6904301213cf91772a1**. GitHub was read directly: its
[merged-main Actions run](https://github.com/Siegfrid5/Dovetail/actions/runs/38607351054)
concluded success for that exact SHA. The [Phase 5 PR run](https://github.com/Siegfrid5/Dovetail/actions/runs/38606885666)
and [branch run](https://github.com/Siegfrid5/Dovetail/actions/runs/38606843677) are recorded in the
Phase 5 publication update. Earlier local/hosted evidence remains historical.

This is deployment preparation only. During implementation, no Supabase connection, hosted migration,
credential change, Vercel provider-settings change/upload/deployment, push, merge, tag or commit was
performed. The implementation finished uncommitted for review. The user subsequently authorized
logical commits, branch publication and a PR with all required CI checks; merging and deployment remain
outside that publication scope. Existing private .env was not edited. Local Postgres fixtures used
isolated schemas and existing guarded role receipts; no demo seed ran against a hosted database.

## Implementation

- Shared explicit server composition preserves the injected Hono app and native Bun listener.
  Vercel memoizes initialization/pool per warm instance, cleans failed initialization and permits
  another attempt; loggers/services remain request-scoped. Imports do not start infrastructure.
- One root Web fetch entry routes APIs/hidden IT POST unchanged. Registered shell routes retain
  production headers/CSP; only compiled assets become static output. Build-time explicit trusted
  module imports are reproducible and ignored. Client filesystem access excludes server/generated paths.
- Vercel requires private Supabase Storage, canonical HTTPS APP_ORIGIN and the documented platform IP
  header. Bad/ambiguous IPs enter the conservative unknown bucket. Native socket-IP trust is unchanged.
- Default Vercel config selects managed Bun 1.x and Sydney; the explicit Node fallback uses the same
  entry. Local Bun 1.3.14 and Node 22.20.0 pins stay unchanged. package engines now bounds Node to
  >=22.20.0 <23 to select the approved fallback major. Optional Argon2 files/platform packages are
  included explicitly; actual provider tracing/runtime remains unverified.
- Migration 0007 adds private IT generation/binding columns and checks, without a new table or grant.
  Existing seats remain generation-one/unbound until reviewed rotation. Bootstrap/demo bind immediately.
  Login checks generation/binding inside its authoritative transaction and mismatches do not change
  IT lockout counters. Public account projections omit both fields.
- Host-only reset, rotation and transfer check owner/schema/ledger/one IT seat, preview observed state,
  require UID/generation/confirmation and recheck under the existing account lock. Same-UID updates,
  session revocation and mandatory audit are atomic. Latest recovery audit invalidates used previews.
  Password work stays outside the final lock. MFA replay resets only for deliberate seed rotation.
- Demo creation requires explicit isolation, a non-production loopback endpoint, empty domain data and
  unused counters. Module metadata may be synchronized first. Four private accounts/counters/audits
  commit together; invalid inputs, existing data or audit failure cause no partial adoption/reset.
- README architecture/design decisions, hosting, IT operations and migration/backup runbooks document
  manual environment cutover, enrollment, bounded owner SQL repair and rollback constraints.

## Before/after verification (local Windows)

Bun **1.3.14**, native Node **22.20.0**, Docker Postgres **17.11**. The configured run used CI=true
and only the dedicated loopback test database. Each real fixture uses an isolated schema, never public.
Existing test deadlines, assertions, policy vectors and retry settings were preserved.

| Check | Phase 5 baseline | Phase 6 final | Skips / failures in configured final |
| --- | ---: | ---: | --- |
| Unit | 149 | **158 passed** (6.61 s) | 0 / 0 |
| Embedded Postgres | 33 | **40 passed** (69.01 s) | 0 / 0 |
| Real Postgres | 52 | **61 passed** (65.10 s) | 0 / 0 |
| Chromium browser | 6 | **7 passed** (25.5 s) | 0 / 0 |
| Strict TypeScript | Passed | Passed | — |
| Native production build | Passed | Passed; JS 283.16 kB, CSS 4.31 kB | — |
| Vercel asset preparation | Not implemented | Passed locally | — |
| Bun and Node hosting build/import/backend | Baseline native compatibility passed | Both passed | — |
| Drizzle generation | Baseline schema captured | No schema changes after 0007 snapshot | — |

The final configured tier commands total **259 passed, zero skipped/failed**. Final default
`bun --no-env-file test` with database/CI/private inputs removed ran **259 cases in 75.41 s**:
**198 passed, 61 explicitly skipped, zero failed**. Its parsed tiers are unit 158/0/0,
embedded 40/0/0 and real 0/61/0 (pass/skip/fail). Baseline no-database results were unit149,
embedded33 and real0/52skip, all with zero failures. No Node compatibility case was skipped locally.

Existing unit contracts retain Bun↔Node hash interoperability, optional-backend absence behavior and
native server/core imports. New local hosting checks build both targets, import source TypeScript and
built entry points without private inputs, import owner commands inertly, and execute Argon2 hash/verify
on both runtimes. They do not emulate Vercel's packager. CI now requires build:vercel and hosting:check
in addition to all existing types/build/database/Node/browser requirements.

New assertions cover canonical origin/storage rejection, trusted-IP spoofing, shell/API routing,
security headers, reusable/retryable initialization, module manifest reproducibility, credential
bindings, local-only CLI safeguards, reset/password replacement, session revocation, preserved replay,
rotation/transfer, stale/reused confirmations, whole-transfer audit rollback and atomic demo refusal.
Two independent-connection barriers cover a verified old login racing transfer and concurrent resets
sharing a preview. Browser handover uses a private fixture process pipe, never an HTTP owner endpoint.

Development evidence: initially noncanonical throwaway replacement secrets correctly failed validation;
the fixtures were corrected. An initial scratch Playwright invocation under Bun stalled before its app
fixture; the supported Node runner completed all seven cases. No deadline/assertion/retry was weakened.

## Integrity and credential review

Protected baseline hashes were captured before feature work in ignored .local/phase6-protected-before.json.
All earlier SQL/snapshots, policy vectors and bun.lock remain byte-identical. The journal retains every
prior entry and appends exactly 0007_phase6_it_recovery. Only the new migration/snapshot are added;
Drizzle subsequently reports no changes. There are no new runtime/development dependencies.

Source fingerprint (SHA-256): **5989148cbdecda782b15aea92670793dff348283413733d8da9dc2a45dd4a732**.
Method: sorted tracked plus non-ignored new file paths, path+NUL+file bytes+NUL; excludes this report and
ignored/generated artifacts so the report can record its own evidence. Baseline logs, counts, hashes
and scanner tooling remain ignored under .local/.

The private-value scan checks source plus client/Vercel/generated artifacts against privately loaded
environment values without displaying them. Generic token/private-key patterns are checked independently.
No private-value/token/key match was found. .env is ignored and untracked; only the placeholder
.env.example is included. Installed dependencies, local state, diagnostic/test/build/provider output and
server module manifests are ignored. git diff --check passes. No files were deleted or staged.

## Specification decisions and remaining limits

The approved Phase 6 adds shared hosting composition, provider IP trust, private generation binding,
manual environment coordination and preview-first local demo/recovery. It preserves existing IT seat,
UIDs/provenance, role/visibility policy, atomic audit/revocation, file lifecycle and counter semantics.
The generation-one legacy exception is deliberate compatibility; newly created IT seats bind immediately.
A confirmation records observed state/public intent, not a password-derived verifier. MFA enrollment
verification and provider environment activation remain deliberate operator steps.

Code/SQL outranks dashboard policy. The runbook includes bounded/audited direct owner unlock and
reviewed generation repair. It does not pretend hosted project ownership is provider superuser access.
A loopback demo URL can be a tunnel; the operator must still choose truly isolated local data.
Consumed rate windows remain separate from account unlock and can require waiting for their expiry.

Unverified/deferred:

- **Phase 6 GitHub Actions:** not run at the implementation review checkpoint. Publication was later
  authorized; this report preserves the local checkpoint. The Phase 6 PR checks and Actions runs provide
  subsequent CI results. Local passes are not CI.
- **Actual Vercel deployment:** packaging/native binary inclusion, managed runtime versions, function/CDN
  routing, real trusted headers, warm behavior, TLS/custom domains, Storage CORS and performance need
  separately authorized isolated provider verification. Sydney is an example; production region is manual.
- **Hosted 0007/recovery:** not applied or tested; no Supabase contact this phase. Earlier hosted evidence
  does not prove this revision, dashboard quota accounting, production recovery or region performance.
- **Cutover/rollback:** every serving instance must run generation-aware code before rotation. Stale
  instances fail IT sign-in closed until manually updated. Rolling back to pre-Phase-6 auth after cutover
  is unsupported without explicit owner review. Full provider backup/restore drills remain unverified.
- Portable export/import/verify, mandatory-log export/pruning, additional adapters and public-demo
  operation remain deferred. Mandatory logs grow indefinitely; monitor capacity and backups.
- Finer account-administration locking and the existing Node password-test timeout watch remain open.
  No flakiness was observed in the final runs; that is not a production load guarantee.

## Changed-file inventory

47 files reviewed at the uncommitted implementation checkpoint:

```text
.env.example
.github/workflows/test.yml
.gitignore
.vercelignore
README.md
adapters/contract-tests/recovery.contract.ts
adapters/hosting/vercel/adapter.ts
api/index.ts
client/vite.config.ts
core/accounts/account.model.ts
core/auth/it-credentials.ts
core/auth/login.ts
db/migrations/0007_phase6_it_recovery.sql
db/migrations/meta/0007_snapshot.json
db/migrations/meta/_journal.json
db/schema/index.ts
docs/ARCHITECTURE.md
docs/DATABASE.md
docs/DEPENDENCIES.md
docs/HOSTING.md
docs/IT-OPERATIONS.md
docs/MIGRATIONS.md
docs/PHASE-5.md
docs/PHASE-6.md
docs/SPEC-DECISIONS.md
e2e/fixtures.ts
e2e/framework.spec.ts
e2e/server.ts
package.json
scripts/bootstrap.ts
scripts/build-vercel.ts
scripts/check-hosting.ts
scripts/it-recovery.ts
scripts/module-manifest.ts
scripts/owner-context.ts
scripts/reset-it.ts
scripts/rotate-it-secret.ts
scripts/seed-demo.ts
scripts/transfer-it.ts
server/factory.ts
server/start.ts
tests/embedded/recovery.test.ts
tests/postgres/recovery-concurrency.test.ts
tests/postgres/recovery.test.ts
tests/unit/phase6.test.ts
vercel.json
vercel.node.json
```

Authorized publication groups: migration/authentication gate; hosting; recovery/demo tooling; tests/CI;
documentation. No application behavior was changed for publication. The implementation-checkpoint
fingerprint above excludes this report; publication status edits do not alter the verified source.
