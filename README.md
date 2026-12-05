# Dovetail

A modular, role-based web framework. Clone it, swap the parts, ship it.

This checkout includes a private multi-day QR feeding app. Start with the
[feeding program guide for a new development machine](docs/FEEDING-PROGRAM.md#continue-development-on-another-device).

**New developer or coding agent?** Start with [the developer starting guide](docs/START-HERE.md)
for the role hierarchy, module relationships, MVC responsibilities and first-feature workflow.
[AGENTS.md](AGENTS.md) is the short repository-wide entry point for coding agents.

Working defaults are Postgres, Supabase or private-disk storage, a native Bun listener and
Vercel/Bun with a Node 22 fallback. The default deployment configuration targets Vercel and
Supabase. Developers own the code and SQL; IT administers application data, with constrained
admins, members and view-only roles.

The HTTP input typing, optional request-concurrency guard and batched post-list changes
passed strict typechecking and 82 tests against disposable local Docker/PostgreSQL 17.
Supabase-only verification passed for application commit `798b2a6` on 2026-11-10:
19 hosted application/Storage checks and the SQL batching contract's 52 assertions.
CI for PR #18 passed Vercel packaging, Bun/Node hosting checks, and isolated browser acceptance.
Verification on a live Vercel deployment, including browser checks, remains pending. See
[the verification scope](docs/HOSTED-VERIFICATION.md#latest-supabase-only-verification) and
the dated hosted results below for the revisions they cover.

Overwatch has developer-controlled local, headless and wireless runtime support.
Wireless supports direct Vercel + Supabase access alongside optional Cloudflare admission.
The dashboard identifies the connected installation and access profile. Apply migrations
through 0014 and review the upgrade instructions/grants before starting upgraded servers.
The [deployment guide](docs/OVERWATCH-DEPLOYMENT.md) covers owner cutovers, direct access,
optional Cloudflare Access and remaining hosted gates. A fresh direct wireless pair passed
[hosted SQL, MFA and browser checks](docs/OVERWATCH-HOSTED-VERIFICATION.md); live Cloudflare
and Supabase Data API denial remain unverified. The [API contract](docs/OVERWATCH-API-SECURITY.md) and generated
[OpenAPI description](docs/overwatch.openapi.json) describe the shared HTTP interface.

Isolated Bun and Node previews passed application, browser, IT rotation/handover and delayed
file-cleanup checks. Production rollout, backup restoration and performance remain unverified.
See [recorded preview evidence](docs/PREVIEW-ACCEPTANCE.md#current-verified-outcome).
Local verification does not repeat hosted checks or deploy.

## Where to change things

| Location | What belongs here |
| --- | --- |
| `modules/`, `client/` | Trusted module definitions, client bindings and the starter UI; [add a module](docs/ADD-MODULE.md) |
| `dovetail.config.ts`, `adapters/`, `server/factory.ts` | Infrastructure composition and database/storage/hosting implementations |
| `config/roles.config.ts`, `config/permissions.config.ts` | Roles, admin subsets, central grants and member visibility |
| `config/uid.config.ts`, `core/uid/` | Identity codes, counters and formats; [UID rules](docs/UID-SYSTEM.md) |
| `config/session.config.ts`, `config/http.config.ts` | Session/cookie lifetimes, request admission and authentication limits |
| `config/logging.config.ts`, `core/logging/` | Audit policy and post-commit hooks; [retention](docs/LOG-RETENTION.md) |
| `config/limits.config.ts` | Volume profiles, quotas, sampling and maintenance targets; [defaults](docs/ARCHITECTURE.md#runtime-defaults-and-limits) |
| `core/`, `db/schema/`, `db/migrations/` | Authorization/services, schema and append-only migration history |
| `scripts/`, `tests/`, `e2e/`, `adapters/contract-tests/` | Owner tools, maintenance and existing verification |
| `adapters/hosting/`, `vercel*.json` | Native/Vercel hosting; [deployment instructions](docs/HOSTING.md) |

Module files are authoritative; synchronize their database metadata explicitly. Module
restrictions intersect central grants. Builds, cold starts and requests never migrate,
synchronize, seed or bootstrap. See [architecture, contracts and configuration](docs/ARCHITECTURE.md).

### Developer-owned extensions

Configuration names do not install or wire implementations. SQLite, S3, alternative UID
strategies and portable export/import/verify retain their fail-fast placeholders as starting
points for developers. No Lambda adapter is supplied. Keep unsupported paths fail-fast until
implemented and verified. Follow the [adapter checklist](docs/ARCHITECTURE.md#developer-owned-adapter-checklist)
and [UID replacement checklist](docs/UID-SYSTEM.md#developer-owned-uid-strategies).

## Run locally

Install Bun 1.3.14 or newer. Node 22.20.0 is the pinned compatibility target (supported range
22.20.0–22.x); the supplied listener, development supervisor and test runner use Bun.

```sh
bun install
bun run typecheck
bun test
```

Copy `.env.example` to ignored `.env` and configure a new local/application database.
`DATABASE_URL` is the restricted runtime connection; `DATABASE_URL_DIRECT` is the separate
owner connection. Supply secrets privately; keep credentials out of Git and command histories.
Follow [database provisioning](docs/DATABASE.md) before running:

```sh
bun run db:admin probe
bun run db:migrate
# Supply DATABASE_RUNTIME_PASSWORD privately before creating a new runtime role.
bun run db:admin provision-runtime
bun run db:admin check
```

For an existing reviewed runtime role, use `db:admin grant-runtime` instead of provisioning again.
Set `SESSION_SECRET`, IT login/secret/TOTP inputs and private storage as described in
[native setup](docs/HOSTING.md#native-development-and-production) and [IT bootstrap/recovery](docs/IT-OPERATIONS.md).
Local disk needs `DOVETAIL_STORAGE_ADAPTER=local` and an absolute private `DOVETAIL_STORAGE_ROOT`.
For plain localhost development set `NODE_ENV=development`, `APP_ORIGIN=http://localhost:5173`
and `DEV_INSECURE_LOCALHOST=true`. Production requires HTTPS and Secure cookies.

```sh
bun run modules:sync
# Privately supply IT_BOOTSTRAP_USERNAME and IT_BOOTSTRAP_PASSWORD.
bun run bootstrap
bun run bootstrap --apply
bun run dev
```

Bootstrap previews first, then atomically creates the first IT seat in an empty accounts table.
Enroll the private TOTP seed as documented in IT operations. Bun serves the API on :3000;
Vite serves localhost:5173 and proxies API requests. No accounts are created automatically.
The [optional local demo](docs/IT-OPERATIONS.md#local-demo) is explicit and isolated.
Module scaffolds support domain routes/views without requiring posts. Register their backend
exports explicitly in modules/server.ts; see [domain modules](docs/ADD-MODULE.md#domain-services-and-explicit-server-registration).
Preview module scaffolding with `bun run generate-module example-name`; add `--apply` after review.

### Database connection pool

Adapters use `prepare: false` and default to one connection per instance. Supabase runtime uses
the transaction pooler; migrations use the direct owner connection. Reuse warm-instance pools.
Long-running hosts can set `DATABASE_POOL_SIZE` after measuring total provider connection limits.
See [database connections](docs/DATABASE.md#supabase-urls) and [hosting](docs/HOSTING.md).

### Optional Docker Postgres

`docker compose up -d --wait` starts disposable Postgres only; run the app natively.
For tests, set `TEST_DATABASE_URL=postgresql://postgres:dovetail-local-only@localhost:5433/dovetail_test`
in your shell, then run `bun run test:db`. There is no persistent volume: removing the container
removes its test data. Use a dedicated test database with schema/role creation and cleanup authority.

## Verification

| Check | Command |
| --- | --- |
| Strict types | `bun run typecheck` |
| Unit / embedded / real Postgres | `bun run test:unit` / `bun run test:embedded` / `bun run test:db` |
| Browser (local Postgres + production build) | `bun run build`, then `bun run test:e2e` |
| Vercel assets and Bun/Node hosting smoke | `bun run build:vercel`, then `bun run hosting:check` |

`bun test` discovers unit, embedded and real-Postgres tiers; browser tests are separate.
Without `TEST_DATABASE_URL`, real tests explicitly skip; `test:db` fails without it.
A supplied unreachable database fails. `CI=true` requires real Postgres and Node compatibility;
Node checks may skip locally when unavailable. PGlite cannot establish multi-connection behavior.
Install Chromium once with `bunx playwright install chromium` (`--with-deps` on Linux).
Remote-head browser fixtures also need OpenSSL on PATH (Windows Git's OpenSSL is detected
automatically). They create disposable localhost TLS certificates and exercise direct and
controlled Cloudflare admission; no live gateway or credentials are used.
CI also checks both staged Vercel targets and native Node imports; see [the workflow](.github/workflows/test.yml).

## Deployment and further reading

Prepare a fresh runtime-specific source copy with `bun --no-env-file run stage:vercel bun` or
`bun --no-env-file run stage:vercel node`; follow [hosting](docs/HOSTING.md) before deploying it.
Keep owner credentials out of serving functions, use private storage and disable the unused Data API.
Hosted `verify:storage`, `verify:phase5`, `preview:acceptance` and `preview:rehearsal` commands
are explicit optional operator tools with private throwaway fixtures; follow
[preview acceptance and guarded cleanup](docs/PREVIEW-ACCEPTANCE.md). Local checks do not deploy.

Current instructions live in [architecture](docs/ARCHITECTURE.md), [database](docs/DATABASE.md),
[IT operations](docs/IT-OPERATIONS.md), [hosting](docs/HOSTING.md) and [migrations](docs/MIGRATIONS.md).
For this version's commit/push, protected preview deployment and live-provider checks, follow
[hosted verification](docs/HOSTED-VERIFICATION.md).
See [dependencies](docs/DEPENDENCIES.md) and [specification decisions](docs/SPEC-DECISIONS.md).
[Phase reports](docs/PHASE-6.md) and dated preview checkpoints preserve historical evidence;
their old limitations/counts apply to their recorded revisions.

Developer-owned placeholders remain discoverable; [extension guidance](docs/EXTENSIONS.md) lists their status, contracts, wiring and verification requirements.
