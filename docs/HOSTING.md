# Hosting and deployment readiness

For current Overwatch placement/profile setup, follow [Overwatch deployment](OVERWATCH-DEPLOYMENT.md).
A fresh direct wireless site/head pair passed [hosted acceptance on 2026-11-03](OVERWATCH-HOSTED-VERIFICATION.md)
using the Bun runtime configuration. Live Cloudflare, successful provider-key HTTP denial,
hosted wireless file operations and an existing hosted upgrade remain unverified. The
[general hosted runbook](HOSTED-VERIFICATION.md) also covers separate integrated Bun/Node checks.

The protected disposable Bun and Node preview deployments passed application/browser checks on
2026-10-15, including Node's packaged Argon2 backend, IT reset, coordinated secret rotation and
same-UID handover. Expiry-delayed physical file deletion also passed with zero retained charge.
Production rollout, backup restoration and load/cost/performance remain unverified. See the
[current acceptance outcome](PREVIEW-ACCEPTANCE.md#current-verified-outcome); its dated checkpoints
preserve the first failed deployments and earlier pending work.

## Composition and environment separation

`server/factory.ts` explicitly assembles validated configuration, the registry, restricted
Postgres pool, private Storage and the injected Hono app. Importing it starts nothing. Native
startup supplies a Bun listener. The Vercel adapter memoizes one initialization promise/pool per
warm instance; a rejected initialization closes its created database and allows a subsequent attempt.
Loggers and services remain request-scoped over shared infrastructure. Pool size defaults to one;
raise `DATABASE_POOL_SIZE` deliberately on long-running hosts and measure aggregate connections.

Builds never migrate, synchronize module rows, seed or bootstrap. Before traffic, an operator
uses the direct owner URL to apply reviewed migrations and grant existing runtime privileges,
explicitly runs module synchronization, and bootstraps IT if the account table is empty. Do this
through separate host tooling, never a function request. Never supply the owner URL to a serving
function. `DATABASE_URL` is the restricted runtime pooler URL with `prepare:false`.
No fallback to owner credentials exists.

The feeding profile uses Postgres for its records and generates label PDFs per request.
Its default configuration starts on Vercel without an object-storage provider. Follow the
[Neon setup](FEEDING-PROGRAM.md#neon-and-vercel) for its restricted connection and offline keys.

The standard site's server-only settings include DATABASE_URL, DATABASE_POOL_SIZE, DOVETAIL_DATABASE_SCHEMA, SESSION_SECRET,
APP_ORIGIN, IT_LOGIN_PATH, IT_LOGIN_SECRET, IT_TOTP_SECRET, IT_CREDENTIAL_GENERATION,
SUPABASE_URL, SUPABASE_STORAGE_SECRET_KEY and SUPABASE_STORAGE_BUCKET. Select Supabase storage
explicitly with DOVETAIL_STORAGE_ADAPTER=supabase. Vercel rejects private-disk storage. Use a
private bucket with its size ceiling configured. The Storage key is the server Secret API key
from Settings > API Keys, not a publishable key or Storage S3 key. Dovetail tables keep provider
roles revoked. Disable the unused Data API and verify that setting separately; a provider
error is not proof of denied access.

Overwatch also uses DOVETAIL_OVERWATCH_MODE, DOVETAIL_RUNTIME_DUTY and the optional
DOVETAIL_INSTALLATION_ID pin. Wireless heads require DOVETAIL_MANAGEMENT_AUDIENCE and an
explicit DOVETAIL_OVERWATCH_GATEWAY=direct or cloudflare matching owner policy. Only the
active management deployment receives IT factors; wireless site and head use different
restricted SQL logins and SESSION_SECRET values. Cloudflare heads additionally require
CLOUDFLARE_ACCESS_ISSUER, CLOUDFLARE_ACCESS_AUDIENCE and CLOUDFLARE_ORIGIN_SECRET. No
Cloudflare settings are needed for direct access. Keep OVERWATCH_OWNER_SECRET,
DATABASE_HEAD_PASSWORD and bootstrap/recovery inputs host-side. See the
[mode-specific setup](OVERWATCH-DEPLOYMENT.md#wireless-sql-and-vercel).

Separate local, preview and production databases/buckets/secrets. Do not reuse production credentials
for branch previews. Do not expose any private value through VITE_* variables. APP_ORIGIN must be
an exact canonical HTTPS origin without path, query, credentials or trailing slash; incoming Host
and forwarding headers cannot select it. NODE_ENV=production and Secure host cookies remain required.
DEV_INSECURE_LOCALHOST is forbidden on Vercel. Keep .env and provider output directories ignored.

## Native development and production

Use a dedicated application database and ignored private environment values from `.env.example`.
For local disk, set `DOVETAIL_STORAGE_ADAPTER=local` and an absolute private
`DOVETAIL_STORAGE_ROOT` outside served assets. Set `NODE_ENV=development`,
`APP_ORIGIN=http://localhost:5173` and explicitly `DEV_INSECURE_LOCALHOST=true`; together these
select the insecure, non-prefixed `dovetail_session` cookie for plain localhost only. Vite
proxies API requests on the browser origin. Follow [database setup](DATABASE.md) and
[IT bootstrap/enrollment](IT-OPERATIONS.md#private-inputs-and-initial-bootstrap), then run
`bun run dev` for native Bun on :3000 plus Vite on localhost:5173. Separate terminals can run
`bun run dev:server` and `bun run dev:client` with the same development environment.

For native production, remove the localhost exception, set `NODE_ENV=production` and an HTTPS
`APP_ORIGIN`, then run `bun run build` and `bun run start`. The supplied listener and development
supervisor use Bun; native Node imports do not supply a Node listener. TLS, process supervision,
durable private storage and tested backups belong to the host's deployment setup.

## Vercel configuration

The root `api/index.ts` exports Web-standard `fetch` handling. The root configs share
that entry point, explicit asset output, Singapore (`sin1`), and inclusion of the React shell plus the
optional native Argon2 package and platform binaries. There is one function. Application API paths
and the private IT login POST are preserved by the catch-all function rewrite. GET/HEAD registered
module routes and the configured private IT page receive the shell. Unknown API paths reach Hono's
JSON 404. The static directory contains Vite's /assets output and the feeding app's service worker,
manifest, and icons. The function serves the HTML shell.

- Default `vercel.json` sets `bunVersion:1.x`. Vercel currently manages that runtime's
  minor version; it cannot be assumed to equal local Bun 1.3.14. No local pin was upgraded.
- For the Node fallback, run `bun --no-env-file run stage:vercel node`. The fresh ignored source
  stage has the reviewed `vercel.node.json` contents as its root `vercel.json`, without bunVersion.
  Deploy that directory explicitly; `--local-config vercel.node.json` from the original checkout
  did not prevent the remote builder from rereading the Bun root config in the first acceptance.
  package.json bounds Node to >=22.20.0 <23 so provider engine selection targets 22, while the provider
  chooses patches. Keep optional packages installed; do not use --omit=optional.
- Build with `bun run build:vercel`; run `bun run hosting:check` locally/CI first.
  Strict source checking retains noEmit, while `rewriteRelativeImportExtensions` makes provider
  TypeScript emission use `.js` imports alongside emitted JavaScript files. The hosting check now
  imports the real emitted file graph under both runtimes, in addition to source and bundled checks.
  `scripts/module-manifest.ts` validates trusted module files and emits explicit imports into
  ignored .generated/server-modules.ts. Rebuild after module changes. No database is involved.
- Singapore matches the Neon phone-testing project. The historical Supabase rehearsals used Sydney.

Current primary references, checked during Phase 6: [Bun runtime configuration](https://vercel.com/docs/project-configuration/vercel-json#bunversion),
[Web function entry points](https://vercel.com/docs/functions/runtimes/node-js),
[Node version selection](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions),
[platform request headers](https://vercel.com/docs/headers/request-headers), and
[function regions](https://vercel.com/docs/functions/configuring-functions/region).

## Staged source deployment

`bun --no-env-file run stage:vercel bun` and `bun --no-env-file run stage:vercel node`
create fresh source copies under ignored `.local/vercel-stage/`, without touching the original
configuration, fetching credentials or contacting a provider. Each stage contains application source,
the build scripts and read-only database privilege checker needed at runtime,
package/lock/compiler configuration and its selected root `vercel.json`.
Owner scripts, migration SQL, tests, private files and prior build/generated output are excluded.
Its build regenerates the module manifest and assets. Installed dependencies are never copied.
Inspect the two source-directory allowlists in `scripts/stage-vercel.ts` when introducing new asset
locations or build scripts. Re-stage after source changes; old stages are deliberate snapshots.

The command records its path/fingerprint in `.local/vercel-stage/latest-bun.json` or `latest-node.json`.
Pass that directory to Vercel with `--cwd`, the stage's absolute `vercel.json` path to `--local-config`,
and the intended `--project`/`--scope`. Do not deploy the repository root for the Node fallback.
See [the disposable preview guide](PREVIEW-ACCEPTANCE.md#corrected-user-redeployment-commands)
for the exact prepared-project commands. Staging and CI do not deploy. Keep saved server environment
variables and All Deployments protection in the provider dashboard.

## Security and delivery

Only this adapter on the Vercel platform accepts x-vercel-forwarded-for. A single valid IP is
normalized; malformed, duplicate/comma-separated or missing values use the conservative unknown-IP
bucket. Arbitrary x-forwarded-for is ignored. The native Bun adapter still uses socket IP and ignores
forwarding headers. A custom reverse proxy must be reviewed separately; setting VERCEL manually is
not proof of a trusted platform.

Shell responses have production CSP, HSTS, no framing, nosniff and no-referrer. The feeding
scanner at /feeding allows same-origin camera access. Microphone and geolocation are disabled.
Sensitive APIs retain private/no-store, cookie/CSRF/origin checks and
bounded bodies. Vite assets are immutable public files. Ordinary direct signed Storage
uploads keep binary bodies out of functions and retain Storage limits/capability expiry.
IT uses an authenticated same-origin file proxy with installation/audience/epoch/session
binding and fresh redemption/attachment/stream checks. Its upload ceiling is 4 MiB;
provider URLs remain server-side. Already delivered bytes and provider operations in flight
cannot be recalled. Legacy signed URLs expire independently and need a reviewed cutover drain.
No public owner or recovery API exists.

## Release and rollback runbook

1. Back up the database and private files; test restoration independently. Follow MIGRATIONS.md.
2. Validate code/CI locally and on the intended provider in a separately authorized isolated preview.
3. Apply migrations through owner tooling, review runtime grants and explicitly synchronize modules.
4. Bootstrap or recover IT through the host runbook; manually set function environment values.
5. Check canonical origin, region, bucket privacy, cookies/CSRF, trusted IP, fresh auth and pooler
   contention. Verify a native Argon2 operation on Node in the actual Linux function artifact.
6. Monitor database/storage budgets, mandatory-log growth, provider costs, cold starts and hashing
   memory (~64 MiB per concurrent hash plus runtime overhead). No background migration/cleanup exists.

Before any IT generation cutover, every serving instance must run generation-aware code. Old instances
then fail IT login closed until their environment catches up. Do not roll back to pre-Phase-6
login code after rotation: that code ignores the gate. Prefer a forward fix on generation-aware code.
An owner-reviewed restore must reconcile account credentials, generation, sessions, audits and files;
reverting a deployment alone does not roll back a database migration or secret generation.

The disposable previews verified actual routing/assets, cookies/CSRF, platform IP handling,
private image upload/download and Node's packaged native backend, followed by coordinated IT
cutovers and physical cleanup. These results apply to the recorded protected deployments.
Production custom-domain/TLS/CDN behavior, sustained warm-instance/load/cold-start performance,
backup restoration and provider cost/quota accounting remain unverified. Provider-managed runtime
patches can change. Local build/import checks alone do not establish deployed behavior; use the
[acceptance record](PREVIEW-ACCEPTANCE.md) for exact identities, results and remaining limits.
