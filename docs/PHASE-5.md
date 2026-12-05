# Phase 5 \u2014 Server, authentication and React starter

Implementation is on codex/phase-5-server-client in C:/dev/dovetail, based on
0b2d4134db12905d61b682d509c4b0668a0395db. GitHub's merged-main run was verified successful:
[Phase 4 main Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38590544342).
At the initial review checkpoint all Phase 5 changes were uncommitted. Publication is now
authorized on the Phase 5 branch; no merge, tag or deployment is authorized.
Phase 6 is not started.

## Delivered behavior and structure

- server/app.ts is an injected Hono fetch application, with authentication, accounts, module
  descriptors, posts/history, uploads and IT-only logs/cleanup routes. Importing it starts no
  listener or connection. server/start.ts explicitly composes a shared runtime pool, registry,
  Storage adapter and bounded password-work gate. Request-scoped loggers/services keep hooks,
  redirects and audit context separate. Bun's host adapter trusts its socket IP only.
- Normal login rejects IT without updating IT lockout counters. IT uses a separately configured
  private path, password, independent secret, DB-clock TOTP and optional exact IP allowlist.
  TOTP is six digits/SHA-1/30 seconds/\u00B11 step; the accepted step advances atomically.
- Verification and replacement hashing occur outside the account advisory lock. The final
  transaction reloads account authority and hash, commits lockout/rehash/login bookkeeping,
  rotates the supplied prior session and appends mandatory authentication audits atomically.
  A changed minimum length does not invalidate an already verified password during rehash.
  Representation-only rehash keeps other sessions; actual password changes still revoke them.
- Pre-auth CSRF is independent of guest sessions: a five-minute signed origin/purpose challenge
  plus HttpOnly nonce cookie. Unsafe cookie calls also need session CSRF and consistent
  Origin/Fetch Metadata. Mixed/duplicate credentials fail closed. Cookies renew from stored
  deadlines, preserving the 60-second touch throttle and fixed absolute expiry.
- RateLimiter uses HMAC keys and one atomic upsert per applicable coarse key/window. Missing IP
  uses a shared bucket; database failures fail admission closed. Password jobs are capped at two
  per instance by default, with excess rejected before hashing. Mandatory logs bypass audit caps.
- Native bootstrap is host-only, preview/apply, current-ledger and empty-account gated. It commits
  the IT account/UID/audit atomically without overwriting a seat or resetting counters. Manual
  authenticator enrollment and deliberate owner unlock are documented; full recovery/handover
  remains Phase 6. No web bootstrap or owner SQL endpoint exists.
- client/ is a functional React/Vite/Router 7 starter with plain responsive CSS, landing/sign-in,
  public news, reusable post/account forms, admin panel and dynamic IT dashboard. It demonstrates
  inline/file types, signed uploads/downloads, revisions/conflicts, trash/restore, editor history,
  paginated logs and exact cleanup confirmation. Stored strings render as text.
- modules/ has separate trusted server definitions and client entries. The root route / is valid;
  _template is excluded. The generator previews, validates and refuses overwrites. New modules
  receive no automatic grant. Explicit starter grants permit module-visible public news only.
- Developer code/SQL remains above IT, then configured admins and lower roles. IT reads all posts;
  admins with a module view grant read all visibilities in that module. The UI never supplies
  authority. No permission editor, schema editor or general SQL console is included.

## API and transport

Successful JSON uses {data,redirect?}; errors use {error:{code,message,...}}. Revision conflicts
are 409 with expected/actual revision; limits are 429 with Retry-After. Hash-work saturation is
503. Unexpected infrastructure errors are sanitized. Sensitive APIs are private/no-store with
security headers; static production responses use a restrictive self/Storage-origin CSP.
Authentication JSON is bounded to 8 KiB, other JSON to 256 KiB, based on actual stream bytes.
Local capability uploads retain size enforcement and a 30-second deadline. config/http.config.ts
contains validated developer overrides.

| Route | Interface |
| --- | --- |
| GET /api/auth/csrf | Guest-independent challenge and nonce cookie |
| POST /api/auth/login | username/password; explicit configured transport |
| POST [IT_LOGIN_PATH]/session | IT password, secret and totp; not publicly advertised |
| GET /api/auth/session | Current validated actor, CSRF and stored deadlines |
| POST /api/auth/logout, /logout-all | CSRF-protected current/all own-session revocation |
| GET/POST /api/accounts; GET/PATCH/DELETE /api/accounts/:uid | Existing authoritative account service |
| GET /api/modules | Sanitized registry descriptors/presentation capabilities |
| GET /api/ui/page?path=... | Resolve the requested UI path without listing the IT login path |
| GET/POST /api/modules/:module/posts | Authorized pagination; explicit editor trash option |
| GET/PATCH/DELETE /api/posts/:uid; POST /restore | Expected-revision post operations |
| GET /api/posts/:uid/versions; POST /versions/:version/restore | Current-editor history |
| GET /api/posts/:uid/download, /versions/:version/download | Freshly authorized short-lived URL |
| POST /api/uploads/prepare, /api/uploads/:id/complete | Bound upload intent and verified publication |
| GET /api/overwatch/modules, /logs, /storage, /cleanup | IT-only stored-module status/logs/report/candidates |
| POST /api/overwatch/cleanup/preview, /confirm | Exact signed selection, actor/revision/expiry-bound |

Header bearer mode is explicitly configurable; the supplied browser starter defaults to HttpOnly
cookies. Neither raw session credentials nor signed capabilities are audit references. Session
rows and audit references contain digests. Private environment values never enter Vite's client
environment; source/private-file exclusions were smoke-tested through the actual dev server.

## Durable data and defaults

0006_phase5_auth_rate_limits.sql, its new snapshot and appended journal entry add private
rate_windows and accounts.last_totp_step. There are nine application RLS tables, ten tables
including the owner-only ledger, two sequences and four trigger functions: 16 grantable objects.
Reviewed runtime grants and independent provider/PUBLIC catalog checks include the new table.
Earlier migration SQL/snapshots and policy vectors are preserved byte-for-byte.

Normal login defaults: 10/IP and 5/account per 15 minutes. IT: 5/IP and 5/account per 15 minutes.
Both remain enabled across profiles. Account lockout remains five failures/15 minutes, with one
mandatory event per transition. Free guest admission is 10/IP/minute (standard 60; unbounded
uncapped); capacity/throttle can return public anonymous context without a UID/session/visit.
Ordinary denial/read audit caps are free 30/60 and standard 120/300 per key/minute. Mandatory
rows bypass caps; admitted ordinary password failures retain 100% sampling/180-day retention.
General request allowances retain their existing profiles. Host firewalls remain first defense.

Expired-window opportunistic deletion is bounded to 50 and writes no per-request cleanup audit.
Host maintenance rates is preview/apply, default 100/max 1,000, with mandatory audit for a nonempty
batch. A row is not created per request. Coarse windows can admit a boundary burst; these are
configurable starting policies, not a global throughput guarantee.

## Baseline and verification

| Check | Untouched Phase 4 baseline | Final Phase 5 |
| --- | --- | --- |
| Configured unit | 137 passed / 0 failed / 0 skipped (4.26 s) | 149 / 0 / 0 (6.31 s) |
| Configured embedded | 22 / 0 / 0 (37.01 s) | 33 / 0 / 0 (104.78 s) |
| Configured real Postgres | 37 / 0 / 0 (41.86 s) | 52 / 0 / 0 (79.50 s) |
| No-database unit | 137 / 0 / 0 (3.74 s) | 149 / 0 / 0 (6.89 s) |
| No-database embedded | 22 / 0 / 0 (36.13 s) | 33 / 0 / 0 (127.12 s) |
| No-database real tier | 0 passed / 0 failed / 37 skipped | 0 / 0 / 52 skipped |
| Strict types | Passed | Passed, including TSX |
| Node compatibility | Passed | Passed; no Node skips |

All 196 baseline cases remain. Phase 5 adds 12 unit, 11 shared cases in each SQL tier and four
real-only races: 234 default cases total. Durations above are test-runner durations, not application
latency measurements. The configured final suite uses CI=true and isolated local Postgres 17.

Bun 1.3.14 / Node 22.20.0 / local Postgres 17.11 / dev-only PGlite 0.5.8. Both configured and
no-database baselines were captured before feature work. Node checks include Bun\u2194Node hashes,
missing optional backend behavior, digest/CSRF compatibility and inert native imports. Browser
checks use disposable application-only profiles, headless Chromium, one worker, no retries and
no trace/HAR/video or personal browser session. Default bun test uses bunfig.toml's tests/ root;
browser acceptance is explicit and required in the updated CI workflow.

- Default bun test, with database/CI/private credentials removed: **182 passed, 52 skipped,
  0 failed**, 234 tests across 27 files, 132.02 seconds. No e2e file was discovered.
- Complete explicit headless Chromium suite after the final build: **6 passed, 0 failed,
  0 skipped**, 26.8 seconds. No retries. Covers guest fallback/login, member history/conflicts/
  trash, admin restrictions, IT factors/logs/cleanup, signed image/PDF/DOCX/XLSX/PPTX uploads
  and invalid bytes, committed revocation and responsive layout.
- Strict typecheck and production build passed; JS bundle 283.16 kB (88.84 kB gzip), CSS 4.31 kB
  (1.50 kB gzip). Desktop/mobile screenshots were inspected from ignored .local output.
- Actual Vite development smoke: landing HTML, same-origin API proxy, private IT endpoint proxy
  passed; direct access to .env, server source and server module definition returned 403.
- Native Node 22.20.0 imports of app/start/auth/limiter/bootstrap/module tools/hosted verifier are
  inert with credentials removed. Bun CLI commands refuse missing runtime/owner configuration.
- Drizzle generation reports **no schema changes** after 0006. All earlier SQL/snapshots and
  JSON vectors retain baseline hashes; the journal preserves prior entries exactly and appends
  0006 only. Lockfile diff is addition-only for the eight approved new direct packages and their
  transitives; existing pins are unchanged. Frozen install reports no changes.
- git diff --check is clean. Source/build private-value scan found zero matches and .env is
  ignored/untracked. Generated builds, browser output, local data/receipts and dependencies are
  ignored. No credentials were printed, staged or committed.

## Hosted evidence

Final complete run: **18 passed / 0 failed / 0 skipped**, zero cleanup errors,
438.55 seconds on project `kibwubxqbiciflunmfvd`, Postgres **17.11**.
UTC 2026-10-14T17:11:06.817Z to 2026-10-14T17:18:25.284Z. The unique bucket was removed,
registered objects were physically absent and fixture role/schema identities returned to baseline.
The earlier complete run also passed 18/18 in 454.09 seconds; it is retained as historical
evidence, rather than substituting targeted reruns.

Hosted fingerprint (ts/tsx/css/html/sql/json/yml plus bun.lock):
`dea36b23522e7dc4e81ba3f1a7a90bc323da15141af26a5a670a32e87eba39e0`.
Review-tree fingerprint: `27da9869557a4b27b63f6949298f34fef6aa1e6d276bb355d393b422e63fa0e7`.
Their sole later delta is removal of two trailing spaces on one blank line in
`tests/unit/import-boundaries.test.ts`; parsed source is identical, and reconstructing those
spaces reproduces the hosted fingerprint exactly. No executable source changed afterward.
Ignored .local files retain both reports, exact timing details and the whitespace/AST proof.

The slowest grouped check was reviewed IT cleanup at 61.303 seconds, including multiple
remote transactions/assertions. These laptop-to-hosted functional checks are not production
request benchmarks. Final object no-store metadata and a 60-second signed-response expiry
were verified; issued capabilities/provider caches still cannot revoke instantly.


The full acceptance extends the original ten Storage checks with eight Phase 5 HTTP/auth checks.
It uses the actual restricted transaction-pooler login and a private unique bucket. Direct owner
access is fixture setup/cleanup only. It checks private defaults/inventory, RLS, unprepared pooled
queries, login/digests/renewal, IT replay, limits/rollback, guest-independent sign-in, CSRF,
visibility/revisions/history, signed uploads/downloads, exact cleanup, quota release and committed
revocation. Public counts, ledger hashes, RLS and fixture identities match before/after. Hosted
public remains at 0004; no application IT bootstrap, credential change or Data API change occurs.
Data API disabled remains user-confirmed. Tests advance only disposable upload expiry before
removing the entire unique bucket; production cleanup still waits for real capability expiry.

## Development findings and corrections

- Early browser attempts found Chromium still installing, ambiguous form labels, and a history
  assertion that matched preview text before a restoration committed. Chromium installation was
  completed, controls received explicit labels, and checks now scope committed post content and
  wait for history closure. The editor refreshes records before closing after a successful save.
  No assertion or timeout was relaxed; the complete browser suite is run after corrections.
- Bun 1.3.14 on Windows stalled asynchronous .rejects assertions around real SQL in the new
  rollback/bootstrap tests. Explicitly awaiting and inspecting the rejection follows the existing
  database contract pattern. Production limiter/bootstrap behavior and deadlines are unchanged.
- Interrupted local tests left receipt-registered fixture resources, causing one subsequent owner
  grant test to fail during guarded teardown. OID/endpoint/dependency-checked receipt recovery
  removed four roles/three schemas, and the clean complete real tier then passed 52/52. No broad
  DROP OWNED or unregistered role deletion was used. Hosted resources were unrelated.
- Existing exact RLS/table-count assertions were extended for rate_windows. The omitted-grant test
  now explicitly omits admin instead of relying on the starter's formerly empty default grants;
  its original omission/delegation assertions remain. All earlier test cases remain present.
- Client navigation validation now matches the strict server redirect rule (including malformed
  escapes and decoded controls), with source boundary checks for erased-only server/core types.
  TypeScript exposed no unresolved compiler finding in this phase.

## Specification differences and follow-ups

Initial IT bootstrap moves from Phase 6 to Phase 5 by approval. React/Vite/Router 7 and explicit
starter modules replace the previously empty UI/server tree. Root module routes and excluded
_template discovery, explicit starter grants, request/body/hash admission defaults, HMAC coarse
rate windows and last accepted TOTP step extend the earlier specification without changing UID,
role hierarchy, immutable history or mutation/audit guarantees. See SPEC-DECISIONS.md.

Publication update:

- **Phase 5 GitHub Actions verified:** [PR run](https://github.com/Siegfrid5/Dovetail/actions/runs/38606885666),
  [branch run](https://github.com/Siegfrid5/Dovetail/actions/runs/38606843677) and
  [merged-main run](https://github.com/Siegfrid5/Dovetail/actions/runs/38607351054) passed types,
  production build, unit, embedded, real Postgres, Node compatibility and browser acceptance.
  This later publication record preserves the original local/hosted evidence above; Phase 6 Actions
  has not run. The remaining deferrals below describe the Phase 5 stopping point.
Unverified/deferred at the Phase 5 stopping point:

- Production deployment, TLS termination, Vercel trusted forwarding/function region, multi-instance
  load and real browser/network deployment behavior remain Phase 6. Bun currently ignores all
  forwarded headers. Native Node server/core imports are verified; the supplied listener is Bun.
- Production Supabase quota/dashboard accounting, region choice, recovery drills and performance
  remain separate from isolated functional acceptance. No hosted public upgrade was performed.
- Mandatory logs retain indefinitely and eventually outgrow finite free capacity. The reviewed
  export-then-prune toolkit remains deferred. Coarse-window rate policies do not replace firewalls.
- Fine account-administration locking remains a measured-throughput follow-up. Login hashing is
  outside the lock; account-write hashing still serializes as previously documented. One-connection
  serverless defaults should be raised deliberately for long-running hosts.
- Full IT recovery/handover, demo seeds, export/import, additional hosting and SQLite/S3/extra UID
  strategies remain deferred/stubs. The Node password-test timeout watch remains open; deadlines
  and assertions were preserved.

## Changed files

The initial review contained these 103 changed/new files. Publication uses logical groups:
(1) migration/schema/privileges; (2) authentication/sessions/limits; (3) HTTP/hosting;
(4) React/modules/scaffolding; (5) contracts/tests/CI; (6) documentation.

```text
.env.example
.github/workflows/test.yml
.gitignore
README.md
adapters/contract-tests/auth.contract.ts
adapters/contract-tests/catalog-privileges.contract.ts
adapters/contract-tests/database.contract.ts
adapters/contract-tests/maintenance.contract.ts
adapters/hosting/bun-server/adapter.ts
bun.lock
client/index.html
client/src/App.tsx
client/src/api/client.ts
client/src/auth/context.tsx
client/src/components/accounts.tsx
client/src/components/common.tsx
client/src/components/dashboard.tsx
client/src/components/landing.tsx
client/src/components/posts.tsx
client/src/components/sign-in.tsx
client/src/lib/dom.ts
client/src/lib/react.ts
client/src/lib/router.ts
client/src/main.tsx
client/src/styles.css
client/vite.config.ts
config/http.config.ts
config/limits.config.ts
config/permissions.config.ts
core/accounts/account.model.ts
core/auth/login.ts
core/auth/password.ts
core/errors/index.ts
core/lib/http.ts
core/lib/modules.ts
core/lib/password.ts
core/lib/security.ts
core/lib/validate.ts
core/logging/logger.ts
core/logging/session-bridge.ts
core/posts/post.service.ts
core/rate-limits/limiter.ts
core/session/session-manager.ts
db/migrations/0006_phase5_auth_rate_limits.sql
db/migrations/meta/0006_snapshot.json
db/migrations/meta/_journal.json
db/schema/index.ts
docs/ADD-MODULE.md
docs/ARCHITECTURE.md
docs/DATABASE.md
docs/DEPENDENCIES.md
docs/LOG-RETENTION.md
docs/PHASE-5.md
docs/SPEC-DECISIONS.md
dovetail.config.ts
e2e/fixtures.ts
e2e/framework.spec.ts
e2e/lib/playwright.ts
e2e/server.ts
modules/_template/client/module.tsx
modules/_template/module.config.ts
modules/admin-panel/client/module.tsx
modules/admin-panel/module.config.ts
modules/it-dashboard/client/module.tsx
modules/it-dashboard/module.config.ts
modules/landing/client/module.tsx
modules/landing/module.config.ts
modules/news/client/module.tsx
modules/news/module.config.ts
modules/sign-in/client/module.tsx
modules/sign-in/module.config.ts
package.json
playwright.config.ts
scripts/bootstrap.ts
scripts/database-admin.ts
scripts/dev.ts
scripts/generate-module.ts
scripts/maintenance.ts
scripts/migrate.ts
scripts/sync-modules.ts
scripts/verify-phase5.ts
scripts/verify-storage.ts
server/app.ts
server/middleware/security.ts
server/middleware/upload.ts
server/routes/accounts.routes.ts
server/routes/auth.routes.ts
server/routes/modules.routes.ts
server/routes/overwatch.routes.ts
server/routes/posts.routes.ts
server/runtime.ts
server/start.ts
tests/embedded/auth.test.ts
tests/helpers/phase5.ts
tests/helpers/runtime.ts
tests/postgres/auth-concurrency.test.ts
tests/postgres/auth.test.ts
tests/unit/import-boundaries.test.ts
tests/unit/permissions.test.ts
tests/unit/phase5-module.test.ts
tests/unit/phase5-node.test.ts
tests/unit/phase5.test.ts
tsconfig.json
```
