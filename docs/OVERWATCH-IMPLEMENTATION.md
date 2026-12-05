# Overwatch implementation status

Implemented in `abfac0067f6221b0b029170b3af21e8f9a9a407a`, with the dashboard sign-in
state fix in `bd3ac4d9bf442e0cb795fd08c12f6f4f6ab94068`, 2026-11-03. Both revisions passed
remote GitHub Actions. A fresh disposable Supabase schema through migration 0013 and two
Bun Vercel deployments passed direct-profile SQL, API and browser verification. The existing
application and historical preview projects were not upgraded. See the
[hosted evidence and limits](OVERWATCH-HOSTED-VERIFICATION.md).

## Implemented

- Owner-controlled installation policy and validated local/headless/wireless deployment
  duties. Serving code never migrates or changes its own policy.
- Server-assigned session installation/audience/epoch binding; legacy IT revocation;
  ordinary-session migration; fresh service authorization and request policy admission.
- Separate restricted site/head SQL roles, RLS isolation of IT credentials/sessions/audits,
  database-stamped audit source and operator binding. Retired head roles lose data access.
- Cloudflare Access signature/issuer/application-audience/expiry checks plus canonical
  origin and independent edge-origin proof. Private issuance is IT-only with existing MFA.
- Optional gateway implementation: explicit direct or Cloudflare owner policy and head
  configuration, direct session auditing without a fabricated operator identity, and profile-aware
  session rules. Migration 0013 retains Cloudflare for existing wireless policy and revokes
  previous IT authority. Upgrade and profile-switch cases pass in disposable local databases.
- Dashboard connection details show the installation, access profile and session audience.
  Client metadata validation rejects malformed IT targets and clears on expiry/logout.
- Owner preview/apply mode cutovers with monotonic epochs, session revocation and atomic
  audit. Shared/exclusive locking orders both service mutations and direct runtime SQL.
- Authenticated IT file proxy, scoped upload intents and cleanup confirmations; checks
  after delayed bodies and before attachment. New provider URLs remain server-side.
- Restricted head-role provisioning and previewed atomic first-admin bootstrap for fresh
  headless installations, retaining a dormant IT provenance record.
- Generated [OpenAPI](overwatch.openapi.json), shared response fixtures and CI drift checks.
  The current dashboard stays in this repository; no SDK or standalone package was added.

Source boundaries include `core/auth`, session/logging/domain services, storage capabilities,
`server/factory.ts`, both hosting adapters, SQL/schema/migration inventories, owner scripts,
shared embedded/real contracts and the independent-connection cutover regression.
Existing IT factor ordering, credential generation, protected-seat rules, domain ownership,
revisions, storage integrity and mandatory transactional auditing remain in force.

## Hosted deployment scope

The [optional gateway plan](OVERWATCH-OPTIONAL-GATEWAY-PLAN.md) is implemented and locally
verified: direct Vercel + Supabase wireless with one IT login/session auditing, alongside
Cloudflare admission. Browser acceptance includes both profiles over disposable HTTPS.

The direct-profile site/head pair is deployed on disposable Vercel projects against one
isolated schema in the existing test Supabase project. Separate site/head SQL authority,
IT MFA, session metadata, accounts/logs and desktop/mobile dashboard behavior passed.
Cloudflare resources and live operator/device verification remain unconfigured. The current
Supabase adapter uses a project-wide secret mapped to service_role. Application object
grants are revoked independently of RLS; wireless startup refuses catalog exposure. A real
BYPASSRLS regression checks that missing grants deny access and grant drift is detected.
Hosted object-grant and actual site/head SQL checks passed, but the Data API probe returned
HTTP 503/PGRST002: this is a provider error, not verified access denial. Same-project Storage
still requires successful key-based HTTP denial and live file-operation verification for this
wireless pair. A separate project or restricted Storage credential is optional hardening.
No file migration was performed.

Cloudflare additionally needs live operator/device identity and revocation, alternate-origin
denials, origin-proof forwarding and dashboard workflow through Access. Both profiles still
need the affected provider/file, legacy URL/stream drain, recovery/backup and resource-budget
gates. SQL cutover output does not certify those gates. Shared business data and provider
availability remain common dependencies. Already transferred bytes and in-flight remote
writes cannot be recalled.

See [deployment instructions](OVERWATCH-DEPLOYMENT.md) for upgrade ordering, private versus
owner environment values, activation/rollback and explicit remaining verification.
The [API/security rules](OVERWATCH-API-SECURITY.md) define the acceptance model.

## Historical local verification before optional gateway changes

On 2026-11-03, before optional gateway changes, 180 unit, 60 embedded Postgres, 79 real Postgres and 7 existing browser acceptance tests
passed. Strict TypeScript, frozen dependency installation, production build, API schema
drift, Bun/Node staging, isolated staged entry imports, emitted JavaScript/Argon2 hosting
checks and Node production imports passed. Final file-stream/size/trust guards also passed
focused embedded and real database regressions after the full suites.

All database changes used disposable local test schemas. Sandbox-only temporary rename
failures passed when rerun with normal filesystem permissions; stalled native asynchronous
rejection assertions were replaced with the repository helper and recorded fixtures recovered.
This is the local CI command pipeline, not a remote GitHub Actions result. Hosted migrations,
Cloudflare resources, deployment, private-gateway browser acceptance and performance/recovery
rehearsals remain unperformed.

## Current optional gateway verification, 2026-11-03

Passed: **184 unit, 62 embedded Postgres, 81 real Postgres and 9 Chromium browser tests**.
Real Postgres ran with CI skips forbidden. TypeScript, frozen dependency installation,
OpenAPI drift, production/Vercel builds, Bun/Node staging, isolated staged entry imports,
emitted JavaScript/Argon2 hosting checks and Node production imports also passed.

New coverage includes migration 0012→0013 with Cloudflare retained and ordinary deadlines
preserved; explicit/mismatched gateway selection; direct MFA login; Cloudflare operator
binding; direct→Cloudflare→direct replacement with new roles/audiences; preview tampering
and replay; old session/file/upload/cleanup rejection; and actual SQL lock waits in both
profile replacement directions. Existing delayed-body and stream revocation checks remain.

Both HTTPS browser workflows exercise the current dashboard, secure cookies/MFA, target
metadata after reload, accounts/logs, decoded PNG upload and checked download, cleanup,
backend/alias denial and metadata clearing on session expiry. Desktop/mobile screenshots
were inspected; UUIDs and controls fit without horizontal overflow. Cloudflare uses a
controlled local gateway and synthetic signing keys; no real operator account is used.

One existing guest-throttle contract failed when its two requests crossed a coarse rate
window boundary. The fixture now fixes only the rate-admission clock; production limiter
behavior is unchanged. The focused embedded regression and the final full real tier pass.

The same required tiers also passed in [remote Actions for the final code revision](https://github.com/Siegfrid5/Dovetail/actions/runs/41514625587).
The subsequent [hosted direct-profile verification](OVERWATCH-HOSTED-VERIFICATION.md) is
separate evidence. Live Cloudflare forwarding, successful provider-key HTTP denial, live
wireless file operations, legacy capability drain, performance budgets and backup/recovery
rehearsal remain outside that hosted pass.
