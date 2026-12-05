# Dependency boundaries

Registry release metadata and repository links were checked on 2026-10-12 (Asia/Shanghai)
before installation. The dates below are UTC publication dates. All versions are exact;
`bun.lock` fixes the complete dependency graph. Phase 5 has nine required runtime packages plus the optional Node Argon2 backend.

Overwatch adds `jose` **6.2.15** (MIT, confirmed against installed metadata on 2026-11-03),
bringing the current required runtime count to ten. Its owning boundary is
`core/auth/cloudflare-access.ts`, which verifies RS256 Access assertions using remote JWKS
with fixed issuer/audience and bounded lookup. Direct wireless requires no Cloudflare
account or gateway configuration; this shared dependency remains in the application package.
No Supabase SDK, new identity provider, dashboard package or Overwatch SDK was added.
See [Overwatch deployment](OVERWATCH-DEPLOYMENT.md) for the explicit profile rules.

| Package | Version | License | Latest stable published | Boundary | First functional use | One-line justification |
| --- | --- | --- | --- | --- | --- | --- |
| hono | 4.13.13 | MIT | 2026-10-04 | `core/lib/http.ts` | Phase 5 | Small Web-standard HTTP router; wrapper only re-exports its app constructor. |
| zod | 4.6.6 | MIT | 2026-10-11 | `core/lib/validate.ts` | Phase 1 | Validates developer configuration now and request/module schemas later through one boundary. |
| drizzle-orm | 0.45.4 | Apache-2.0 | 2026-10-08 | `core/lib/db.ts` | Phase 1 | SQL-like schema and query tools with replaceable Postgres drivers. |
| postgres | 3.4.9 | Unlicense | 2026-04-05 | `adapters/database/postgres.adapter.ts` | Phase 1 | One database-driver boundary runs on both Bun and Node and supports unprepared pooled queries. |
| otpauth | 9.5.2 | MIT | 2026-09-03 | `core/lib/totp.ts` | Phase 5 | Small TOTP implementation for the separate IT sign-in flow; no auth framework. |
| file-type | 22.1.1 | MIT | 2026-09-17 | `core/lib/filetype.ts` | Phase 4 | Detects binary signatures for server-side upload validation; wrapper is a single re-export. |

Optional runtime dependency:

| Package | Version | License | Latest stable published | Boundary / first use |
| --- | --- | --- | --- | --- |
| @node-rs/argon2 | 2.2.2 | MIT | 2026-10-06 | `core/lib/password.ts`, Phase 2. Lazy Node fallback; native platform packages are optional transitives. Bun uses its built-in asynchronous password API and works without this package. |

Dev dependencies:

| Package | Version | License | Latest stable published | Boundary / purpose |
| --- | --- | --- | --- | --- |
| drizzle-kit | 0.31.11 | MIT | 2026-09-21 | Offline schema migration generator, Phase 1. |
| @electric-sql/pglite | 0.5.8 | Apache-2.0; PostgreSQL components use PostgreSQL License | 2026-08-26 | `tests/helpers/embedded.ts`, embedded SQL testing, Phase 1; never a production database adapter. |

Sources: [Hono](https://github.com/honojs/hono), [Zod](https://github.com/colinhacks/zod),
[Drizzle](https://github.com/drizzle-team/drizzle-orm), [postgres.js](https://github.com/porsager/postgres),
[OTPAuth](https://github.com/hectorm/otpauth), [file-type](https://github.com/sindresorhus/file-type),
[PGlite](https://github.com/electric-sql/pglite). Recent stable releases provide maintenance
evidence; the registry metadata reports each package's license. PGlite's component licensing
is described in its repository. Bun 1.3.14 with Drizzle 0.45.4/PGlite 0.5.8 was verified locally.

Third-party imports stay in their owning boundaries; Drizzle subpaths are grouped in its wrapper,
with the driver import confined to its adapter. Drizzle schema symbols and migration
readers also go through its wrapper. The PGlite Drizzle driver is lazily loaded only by the
test harness. Adapter drivers stay in their adapters. Core outside `core/lib/` imports no
third-party library, `node:`/`bun:` module, or Bun runtime global. Boundary tests enforce this.

`Bun.password` is not a dependency. The Phase 2 wrapper uses Argon2id v19, with the same
memory/iteration/parallelism settings on Bun and Node. Node deployments must install optional
packages; omission produces an explicit installation error. Cross-runtime verification and
Bun-without-package behavior are tested. [node-rs Argon2](https://github.com/napi-rs/node-rs/tree/main/packages/argon2)
uses Rust native bindings and has a recent stable release, rather than adding an auth framework.
React and client tooling are installed in Phase 5 as recorded below.

Phase 3 adds no packages. Session tokens, SHA-256 and HMAC use standard Web Crypto on Bun
and Node; hooks use Promise/AbortController/timers. PGlite remains dev-only. Hono and otpauth
remain minimal wrappers first used in Phase 5; file-type remains first used in Phase 4.

Phase 3.5a adds development tooling only (pins checked 2026-10-13):

| Package | Version | License | Purpose |
| --- | --- | --- | --- |
| typescript | 5.9.3 | Apache-2.0 | Strict, no-emit TypeScript checking; supports erasableSyntaxOnly (initial hybrid adoption also checked JavaScript). |
| @types/bun | 1.3.14 | MIT | Bun runtime/test/compiler declarations matching the pinned runtime; pulls bun-types. |
| @types/node | 22.20.5 | MIT | Node 22 API declarations for host scripts/tests; pulls undici-types. |

No required or optional runtime dependency changed. The lockfile adds exactly these three
pins and two declaration-only transitives; all existing resolved packages are unchanged.
Library declaration checking is skipped; every repository source module is checked strictly
(currently all TypeScript).
The pinned Drizzle session API and Argon2 enum declaration bridges are described in the
Phase 3.5a report. They do not change driver or hashing behavior.

Phase 3.5b adds no dependencies and leaves bun.lock byte-identical. All existing source,
tests and host tooling are now TypeScript; strict typechecking disallows JavaScript source.
The Bun test runner remains Bun-specific. Node 22.20.0 directly imports the auth facade and
migration/maintenance modules using native type stripping; no build or loader is added.

## Phase 4 storage and discovery

No dependencies or lockfile changes. Supabase Storage uses native `fetch`, `AbortSignal` and Web Crypto; local disk uses Node filesystem APIs inside its adapter. Trusted module discovery uses standard filesystem imports in `core/lib/modules.ts`, compatible with Bun and native Node 22.20.0 TypeScript stripping. `file-type` now performs its planned first functional use for JPEG/PNG/GIF/WebP, PDF and modern Office detection.

Detection is a format allowlist, not malware scanning, document validation or certification that an Office archive contains no macros. Detected macro-enabled and legacy Office types are rejected. Keep dependencies patched and add an external scanner if your product requires stronger content assurances.


## Phase 5 browser and HTTP use

Exact pins were checked against installed package metadata and current primary documentation
on 2026-10-15. These add three runtime and five development packages, with no replacement of
existing package versions. Frozen bun.lock records their complete transitives.

| Package | Pin | License | Owning boundary / first use |
| --- | --- | --- | --- |
| react | 19.3.0 | MIT | Direct client/module imports and JSX runtime |
| react-dom | 19.3.0 | MIT | client/src/main.tsx root renderer |
| react-router | 7.18.4 | MIT | Direct client imports; registry-driven routes |
| vite | 8.3.4 | MIT | client/vite.config.ts/build commands; development only |
| @vitejs/plugin-react | 6.1.2 | MIT | client/vite.config.ts; development only |
| @playwright/test | 1.64.1 | Apache-2.0 | e2e/lib/playwright.ts; explicit disposable browser tests only |
| @types/react | 19.3.0 | MIT | TSX declarations; development only |
| @types/react-dom | 19.3.0 | MIT | DOM renderer declarations; development only |

Maintenance evidence and rationale: [React releases](https://react.dev/versions) lists 19.3;
[Router 7 documentation](https://reactrouter.com/7.18.4/start/declarative/installation) documents
the pinned stable line, and [Vite requirements](https://vite.dev/guide/) support Node 22.20.0.
Router 7 preserves that supported native Node baseline; Router 8 would raise it. Playwright is
maintained by [Microsoft](https://github.com/microsoft/playwright), and Vite's React plugin is
maintained in [vite-plugin-react](https://github.com/vitejs/vite-plugin-react). Installed license
metadata is checked rather than assuming all tools share one license.

Hono and OTPAuth now perform their planned Phase 5 use. Their wrappers remain re-exports;
secureHeaders is also re-exported through the Hono boundary. No auth framework, UI kit, Storage
SDK or client database SDK is added. Supabase API access uses fetch and the server-only Secret
key in the apikey header, following [Supabase API-key guidance](https://supabase.com/docs/guides/getting-started/api-keys).

TypeScript extends strict checking to TSX. Bun's TSX scanner synthesizes React require imports;
the boundary test uses the TypeScript source AST for TSX to check actual static/dynamic/require
imports without counting generated JSX machinery as handwritten library escapes. Browser imports
of server/core contracts are erased import type statements. Vite bundles only client entries;
native Node 22.20.0 type stripping still runs server/core imports without a build/loader.

Phase 6 adds no runtime or development dependencies and does not change bun.lock. Hosting uses native
Web fetch and Node filesystem APIs; manifest generation/build checks use the already-installed Bun.
Node fallback keeps optional @node-rs/argon2 plus its OS/architecture package installed and explicitly
included in function files. Local Bun 1.3.14/Node 22.20.0 pins remain; package engines bounds Node to
>=22.20.0 <23. Vercel's managed runtime patches/minors and native-binary tracing require a later actual
deployment check; local import/backend checks are not evidence of provider packaging.
