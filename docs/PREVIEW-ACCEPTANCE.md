# Isolated preview acceptance

## Current verified outcome

On 2026-11-03, a fresh direct wireless site/head pair passed hosted SQL isolation, IT MFA,
session metadata, accounts/logs, logout and desktop/mobile browser checks. Both disposable
Vercel projects use the Bun runtime configuration against one isolated Supabase schema
through migration 0013. Final code `bd3ac4d9bf442e0cb795fd08c12f6f4f6ab94068` passed remote
CI with 184 unit / 62 embedded / 81 real PostgreSQL / 9 browser cases. See the
[canonical Overwatch hosted record](OVERWATCH-HOSTED-VERIFICATION.md) for exact deployments,
CI links and limits. The Data API returned HTTP 503/PGRST002, not verified access denial;
Cloudflare and hosted wireless file operations remain unverified.

The older integrated Bun/Node fixtures below were not upgraded. Their dated results and
intermediate failures remain historical evidence, not current Overwatch deployment claims.

## Historical integrated outcome — 2026-10-15

At this checkpoint, both generation 1→2 rotation and generation 2→3 same-UID handover were verified on the protected Bun and Node deployments. The preservation marker was soft-deleted and purged only after both passed. All three registered file intents were physically deleted with zero charge. Fixture/projects/accounts/schema/roles/bucket/audits remained for review. The local real-Postgres gap was closed by a fresh 69-pass run on healthy Postgres 17.11 with CI=true; actual PR and push Actions passed for published code commit 9db0414; see the dated evidence below.

| Checkpoint | Outcome |
|---|---|
| Generation 1→2 secret rotation | Bun and Node verified; same username/password/MFA |
| Generation 2→3 handover | Bun and Node verified; same IT UID/provenance/counters/history through cutover |
| Recorded rehearsal groups | 22 passed; one separately retained historical baseline failure |
| Expired registered file intents | 3 deleted; 0 charged bytes; all 6 keys independently absent |
| Exact preservation marker | Soft-deleted then purged; 0 posts / 0 versions remain |
| Retained review fixture | 4 accounts including 1 IT; schema/roles/private bucket retained |
| Owner/public/privacy | Unchanged public; owner administration retained; private inventory/defaults and 9 RLS tables checked |
| Latest local unit/embedded | 180 unit / 48 embedded passed in the preceding same-code verification |
| Fresh local real-Postgres recheck | 69 passed / 0 failed / 0 skipped; Postgres 17.11; CI=true; 103,254 ms |
| Latest no-database tests | 180 unit / 48 embedded passed; 69 real explicitly skipped; 0 failures |
| Other local checks | Strict types, production build, Bun/Node hosting emission/import/Argon2 passed |
| Actual Actions for these changes | Code commit 9db0414: PR and push green; 180 unit / 48 embedded / 69 real / 7 browser; Node/types/build passed |

The earlier unavailable-Docker run remains recorded below as 69 connection failures. After Docker became available, a new complete real-tier run passed all 69 cases. Unit/embedded and the fresh real tier were executed separately; this does not claim a new single-command full-suite run. Deployed/local evidence does not replace actual GitHub CI. Full fixture retirement, production load/cost/backup recovery and provider quota accounting remain outside this acceptance.


This host-only runner prepares durable fixtures for disposable Vercel projects. It does **not** deploy, upload Vercel environment variables, modify hosted `public`, or reuse the existing runtime login. Importing it does nothing.

It prepares integrated/local runtime policies, not wireless SQL isolation. A separate head
needs additional reviewed roles, restored duty policies and owner cutover; do not switch
this permissive fixture to wireless through environment values alone. See
[hosted preparation](HOSTED-VERIFICATION.md#2-prepare-isolated-provider-resources).

```powershell
bun run preview:acceptance prepare
bun run preview:acceptance prepare --apply
bun run preview:acceptance inspect .local/preview-acceptance/BUCKET/receipt.json
```

`prepare` is read-only by default. It requires matching `SUPABASE_TEST_PROJECT_REF`, `SUPABASE_URL`, `DATABASE_URL_DIRECT` and the transaction-pooler endpoint in `DATABASE_URL`, plus `SUPABASE_STORAGE_SECRET_KEY`. The key is the server-only **Secret API key from Settings > API Keys**, not an S3 credential. Owner URLs require direct TLS access; runtime uses port 6543 with TLS and postgres.js `prepare: false`. Never paste real credentials into chat.

Apply creates a unique schema and two unique roles. The migration owner is NOLOGIN, NOCREATEROLE, NOSUPERUSER and NOBYPASSRLS. The runtime is a separate restricted LOGIN with a fresh password stored as a SCRAM verifier. Your provisioning administrator retains direct **ADMIN TRUE, SET TRUE, INHERIT FALSE** authority over both roles, checked before login activation. Earlier migrations run unchanged under the disposable owner. Only the new schema's existing RLS policies are rebound to the disposable runtime role; all application tables retain RLS, including the SELECT-only installation policy. Runtime grants exclude the migration ledger, schema creation, protected truncation and log mutation.

Setup uses the real bootstrap and account services for one IT, admin, member and persisted view-only account, with independently generated passwords, a fresh session secret and independent IT login secret/TOTP seed. It synchronizes the trusted module definitions. It creates a unique **private** bucket with a **10 MiB per-object ceiling**; the application retains its free-profile 400 MiB quota and conservative reservation accounting. The Data API setting is user-confirmed disabled, not inferred from SQL.

The resulting files are ignored under `.local/preview-acceptance/BUCKET/`:

- `receipt.json`: credential-free project/resource identities, source fingerprint, public-schema baseline and status.
- `database.json`: credential-free role/schema OIDs and administrator identity, persisted before provisioning transactions commit. Recovery uses this journal if an interrupted outer receipt is stale.
- `private.json`: **sensitive** disposable account credentials and server environment values. Keep it local. Permissions request owner-only access where supported; this is not encryption or a substitute for Windows account security.

No existing `.env` values are changed. `private.json` includes **no direct owner/test URL**. Do not upload this whole file: its account passwords are test inputs, not function environment variables. Later, manually copy only its `environment` entries to each disposable Vercel project. Set a separately verified canonical HTTPS `APP_ORIGIN` for each project; it is deliberately absent now, so startup fails closed until configured. Never place any server variables in `VITE_*` or client bundles.

`inspect` verifies the recorded database endpoint, database/administrator OIDs, role administration, schema/owner OIDs and dependencies; migration inventory; provider/PUBLIC exposure; private owner defaults; all nine RLS tables; four active account roles; parameterized unprepared access through the new restricted pooled login; forbidden runtime privileges; and bucket identity, privacy and ceiling. It reports whether the hosted public baseline and source fingerprint remain unchanged. These are infrastructure preparation checks, **not** a deployed Vercel routing/cookie/IP/Argon2 acceptance result. No automatic retries or deadline increases are added.

## Cleanup and recovery

Stop both disposable deployments first. Preview before removal:

```powershell
bun run preview:acceptance cleanup .local/preview-acceptance/BUCKET/receipt.json
bun run preview:acceptance cleanup .local/preview-acceptance/BUCKET/receipt.json --apply
```

Cleanup verifies names, project, bucket creation timestamp, database identity, role/schema OIDs, retained owner authority and absence of external dependencies. It empties and deletes only the registered private bucket, then uses the existing guarded SQL cleanup. SQL cleanup retains its short transaction-local timeouts. Policy-role dependencies are allowed only when the policy belongs to a table in a registered schema; an outside policy blocks deletion. No cluster-wide `DROP OWNED`, provider-role changes or broad cascade is used.

Never reuse a removed bucket name: deletion invalidates its old signed upload capabilities. A network failure can leave partial resources; receipts remain for explicit recovery. An unconfirmed bucket identity blocks automatic deletion rather than adopting an unknown resource. Preview/apply can be repeated for already-absent SQL resources. Private credentials remain locally after cleanup so the operator can deliberately remove them after review.

Code/SQL remains the highest authority. To inspect or repair this fixture as its migration owner, connect privately with the provisioning administrator, verify the receipt's OIDs and use `BEGIN; SET LOCAL ROLE "RECEIPT_OWNER"; SET LOCAL search_path TO "RECEIPT_SCHEMA", pg_catalog; ...; COMMIT;`. The administrator retains the right to change role membership, schema, rows, columns and protections deliberately. Application IT safeguards restrict application operations, not owner authority. Host recovery functions can receive `asPreviewOwner` with that exact registered role/schema; standard CLI commands must not accidentally target `public`.

## Next acceptance gate

The two empty Vercel projects are already configured in Sydney, with Bun as the default and a separate Node 22 fallback. No deployment or provider environment update occurs here. A separately authorized deployment should verify routing, cookie/CSRF behavior, trusted platform IP, pooled operations, private upload/download and the actually packaged Node Argon2 backend, then rehearse generation-aware IT rotation/recovery on these disposable accounts. Local hosting checks do not certify Vercel's packager. Standard deployment protection may require an authorized test access method; do not disable it silently.

The very first deployment of a new project can be designated Production by Vercel even though the project is disposable. Confirm that separately before deploying. Production-region selection and actual deployment acceptance remain open.

Both disposable Vercel projects will share these fixture accounts and database state. Run IT TOTP and recovery acceptance sequentially: a TOTP step is consumed once across instances, and a generation cutover requires coordinating both projects' manual environment updates. These credentials and this bucket must never become production data.
## Preparation verification — 2026-10-15

Prepared from merged Phase 6 base `03e0b452801ed9b69cad672b4c929877b54d2abf` on `codex/isolated-preview-acceptance`, with the uncommitted source fingerprint recorded in the ignored receipt. No deployment, commit or push was made.

| Check | Local result |
|---|---|
| Strict TypeScript | Passed |
| Production client build | Passed |
| Bun 1.3.14 and Node 22.20.0 hosting/import/Argon2 smoke checks | Passed |
| Unit, configured Postgres run | 166 passed, 0 skipped, 0 failed |
| Embedded, configured Postgres run | 42 passed, 0 skipped, 0 failed |
| Real local Postgres 17, `CI=true` | 63 passed, 0 skipped, 0 failed |
| No-database run | 166 unit + 42 embedded passed; 63 real cases explicitly skipped; 0 failed |
| Protected migrations, metadata, policy vectors and lockfile | All 18 baseline file hashes unchanged |
| Known private values in repository/build artifacts | Zero findings |

The initial new real-tier harness stalled while an asynchronous rejection matcher held up PostgreSQL progress. The new contract now awaits the operation before asserting rejection, including the injected error's wrapped cause. Both new real-tier cases and the complete final suite pass without relaxing assertions or deadlines. All four registered local diagnostic fixtures were removed through their receipts. Earlier failed logs remain ignored, separately from final results.

**Actual Supabase preparation inspection:** PostgreSQL 17.11, direct TLS verified, 16 inventoried objects, nine RLS application tables, four active accounts whose generated passwords were verified privately, IT generation binding verified, zero provider/PUBLIC object exposure, safe defaults, both roles still directly administrable, and the fresh restricted transaction-pooler login working with zero prepared statements. The private bucket's identity, private flag and 10 MiB ceiling were verified. Hosted public data/definitions, administrator defaults and the preparation source fingerprint matched their baselines. Resource names, OIDs and the timestamped result are in ignored `receipt.json`, `database.json` and `inspection.json`.

These hosted checks verify the prepared fixture. They are not a fresh run of the entire real-Postgres test suite against Supabase, nor a Vercel deployment acceptance run. The new branch's GitHub Actions, deployed routing/cookies/CSRF/trusted-IP behavior, actual provider packaging, browser acceptance, Storage upload/download through the deployed app, and IT rotation/recovery rehearsal remain unverified. Data API disabling remains user-confirmed. The prepared resources intentionally remain available for the separately authorized deployment test.
## Private Vercel entry files and deployment sequence

Two exact runtime `.env` files were generated locally from the prepared fixture's private configuration. Each has 15 entries, contains only runtime configuration and remains ignored. Values must be entered manually in each project's **Settings > Environment Variables**, targeting **Production** for its first deployment. The project domains below were verified through the Vercel API; no placeholder origin is used.

| Disposable project | Private file, relative to the fixture directory | APP_ORIGIN |
|---|---|---|
| dovetail-preview-bun | vercel-bun.env | https://dovetail-preview-bun.vercel.app |
| dovetail-preview-node | vercel-node.env | https://dovetail-preview-node.vercel.app |

The fixture directory is `.local/preview-acceptance/dovetail-preview-b41caf4b9bafb8c49007b04c/`. Import or privately copy each file's `KEY=value` entries into the matching project. Preserve every value exactly. Do not import the original owner `.env` or the account-credential portion of `private.json`; the runtime files already contain the restricted login, private bucket and fresh server-only factors. There are no `VITE_*`, owner URLs, migration/test credentials or recovery inputs in them. `VERCEL` is supplied by the platform.

The CLI is authenticated as `siegfrid5`. Both projects now have Vercel Authentication set to **All Deployments**, verified by API readback; their environment-variable lists were still empty when these files were generated. A dry run for each target included zero private files. Vercel includes an empty, zero-byte `.local` directory marker in the inventory, with all its contents excluded; it contains no credential files. Neither dry run created a deployment.

Vercel's first deployment is always labelled Production, even without `--prod`; this refers only to these disposable test projects. All Deployments protection keeps their canonical domains private too. Historical first deployment commands are shown below for diagnosis. Both produced Ready builds but HTTP 500 at startup; the Node build also selected Bun. Do not repeat them unchanged. See the deployed findings below before preparing a corrected deployment:

```powershell
cd C:\dev\dovetail
node .local/vercel-cli/node_modules/vercel/dist/index.js deploy --project dovetail-preview-bun --scope siegfrid5s-projects --local-config vercel.json --prod --yes
# Inspect the Bun build and acceptance results before deploying the fallback.
node .local/vercel-cli/node_modules/vercel/dist/index.js deploy --project dovetail-preview-node --scope siegfrid5s-projects --local-config vercel.node.json --prod --yes
```

The historical commands above are superseded by the corrected staging commands below. The Node target must ultimately place the Node configuration at the uploaded root `vercel.json`. In the first remote build, `--local-config vercel.node.json` alone did not prevent the server builder from rereading the Bun root configuration. Keep all protection enabled. Authenticated `vercel curl` can obtain authorized protection bypass for API automation. Do not use verbose requests, traces or raw cookie/token output. Isolated browser automation needs protection access scoped only to the two project origins and must not attach protection credentials to Supabase Storage requests.

The deployed acceptance sequence is: verify actual function runtime/build and page/API/static routing; inspect CSP/security headers; verify secure cookies, CSRF/origin rejection and trusted-IP handling; exercise normal/IT sign-in and restrictions; exercise post revisions/history and private upload/download/cleanup; inspect pooled database operations; then rehearse IT reset/rotation/handover. Confirm stale generation rejection, session revocation and retained SQL-owner control. Native Node login must exercise the packaged optional Argon2 backend. The existing `test:e2e` creates **local** fixtures and does not test Vercel simply by setting a URL; a dedicated remote HTTP/browser harness is still needed. Record deployed results separately from local and hosted fixture preparation.

IT generation rehearsal affects both projects because they share the fixture seat. Replacement secrets/seed/generation must be supplied in new ignored private files, entered manually in both project environments, and deployed in the documented sequence. Old instances must fail IT sign-in after cutover. Do not rotate existing `public` credentials or change the database runtime password. Current deployment and remote acceptance results remain pending.

References: [first deployment and CLI](https://vercel.com/docs/cli/deploy), [All Deployments protection](https://vercel.com/docs/deployment-protection), [authenticated CLI requests](https://vercel.com/docs/cli/curl), [upload exclusions](https://vercel.com/docs/deployments/vercel-ignore).

## First deployed acceptance attempt — 2026-10-15

The user created both deployments successfully through the CLI. Authenticated smoke testing found server startup failure on both:

| Target | Deployment | Build | Protected access | Static JS | Application startup |
|---|---|---|---|---|---|
| Bun | dpl_8YiAuvxGcMNE2mvpBZUfdeQa92ue | Ready | Passed: unauthenticated 302 | Passed: 200, byte-identical to local build | Failed: HTTP 500 |
| Node-labelled | dpl_8Ucy7Vs7ZiM6YKfLvRu6v9HSL4aA | Ready | Passed: unauthenticated 302 | Passed: 200, byte-identical to local build | Failed: HTTP 500; actually selected Bun |

Both deployments target Sydney functions. Washington/IAD in the build logs is the build-machine location, not evidence that the function region changed. The 15 expected environment-variable names are present on both projects; values were not printed. Deployment Protection remains All Deployments.

Sanitized runtime evidence on both: `ResolveMessage {}` followed by `Bun process exited with exit status: 1`. The application did not reach its own sanitized error handler. Authentication, cookie/CSRF, trusted-IP, pooled application requests, deployed private Storage, Node native-backend behavior and credential rotation/recovery therefore remain blocked, not passed. No login/password attempts, post writes or uploads were made by this run.

Two packaging findings explain the next work:

1. Current TypeScript emit writes JavaScript filenames while retaining relative `.ts` imports. Vercel's function builder renames compiled TypeScript files to JavaScript. An ignored local `createProgram` reproduction failed under both Bun and Node with the missing `.generated/server-modules.ts` import. With only `rewriteRelativeImportExtensions: true`, emitted entry imports and inert fetch passed on both. This is the likely common startup cause; the hosted runtime log does not identify its missing module. Add the emit option and an emitted-JavaScript regression check, retaining native TypeScript imports and existing strict/no-emit checks.
2. The Node deployment's remote build explicitly logged: `Since "bunVersion" is set in vercel.json, using "bun"`. Both uploaded source trees contain the same Bun root configuration. Stage a reviewed Node source copy with the contents of `vercel.node.json` as its root `vercel.json`, then verify the remote build actually selects Node. The previous direct --local-config instruction was insufficient. Do not claim a Node or Argon2 packaging pass until the corrected deployed login works.

The evidence is preserved under ignored `.local/vercel-acceptance-initial.json`, `vercel-acceptance-independent.json`, `vercel-*-initial-errors.json`, `vercel-*-build.log` and `vercel-emit-comparison.json`. CLI argument placement initially caused a curl invocation error; that transport-only error was corrected before these HTTP results. No application source, schema, runtime credentials or deployed environment values were changed to obtain these results. No replacement deployment was created.

References: [Vercel TypeScript emit and renaming](https://github.com/vercel/vercel/blob/main/packages/node/src/build.ts), [Vercel runtime selection](https://github.com/vercel/vercel/blob/main/packages/build-utils/src/fs/run-user-scripts.ts).

## Corrected user redeployment commands

The TypeScript configuration now enables `rewriteRelativeImportExtensions`; strict/no-emit source checks remain enabled. The required local/CI hosting check also emits the actual function import graph and runs it under Bun and Node, including source-to-emitted password verification in both directions. Five new unit cases cover staging privacy/runtime selection/repeatability, missing-rewrite rejection and inert imports. No runtime dependency or lockfile/migration change is needed.

The local staging command creates fresh, ignored source copies, leaving the original root config unchanged. Node receives the Node config as the stage's root `vercel.json`. These stages contain no environment files, provider state, owner/recovery scripts, migration SQL, tests, node_modules or old generated output. The build regenerates its own trusted module manifest and assets. Re-stage whenever application source changes.

From PowerShell, deploy the prepared Bun stage first:

```powershell
cd C:\dev\dovetail
$vercelCli = 'C:\dev\dovetail\.local\vercel-cli\node_modules\vercel\dist\index.js'
$bunStage = (Get-Content .local\vercel-stage\latest-bun.json -Raw | ConvertFrom-Json).directory
node $vercelCli deploy --cwd $bunStage --project dovetail-preview-bun --scope siegfrid5s-projects --local-config "$bunStage\vercel.json" --prod --yes
```

After its build completes, deploy the Node stage:

```powershell
$nodeStage = (Get-Content .local\vercel-stage\latest-node.json -Raw | ConvertFrom-Json).directory
node $vercelCli deploy --cwd $nodeStage --project dovetail-preview-node --scope siegfrid5s-projects --local-config "$nodeStage\vercel.json" --prod --yes
```

These commands reuse the saved server variables and disposable projects. They require no Git commit/push and change no Supabase resources. The user runs deployment; no redeployment was performed during this local fix. Send the resulting two deployment URLs for a new acceptance run. Verify the Node remote build actually selects Node and retain prior failed evidence. Do not count local emitted imports as a deployed startup, auth, Storage or recovery pass.

To regenerate stages after code changes: `bun --no-env-file run stage:vercel bun`, then `bun --no-env-file run stage:vercel node`. The commands above read the latest prepared paths.
## Local correction verification — 2026-10-15

The corrected source remains uncommitted on `codex/isolated-preview-acceptance`. No deployment, commit, push, provider environment update or Supabase operation was performed during this packaging fix.

| Check | Result |
|---|---|
| Strict types and production build | Passed |
| Five new packaging regression cases | Passed; included in the unit total |
| Unit | 171 passed, 0 failed, 0 skipped |
| Embedded Postgres | 42 passed, 0 failed, 0 skipped |
| Real local Postgres with CI enforcement | 63 passed, 0 failed, 0 skipped |
| No-database run | 213 passed, 63 real-tier cases explicitly skipped, 0 failed |
| Native TypeScript, bundled and emitted-JavaScript imports under Bun 1.3.14 / Node 22.20.0 | Passed; 69 JavaScript files emitted |
| Source ↔ emitted password hash verification under each runtime | Passed |
| Frozen install and production build inside both source stages | Passed |
| Vercel no-upload dry runs | 110 source files per target, no private/generated files; selected root config verified |
| Stage source/lock comparison | Matches current source and selected runtime config |
| Protected migration history, policy vectors and lockfile | All 18 baseline file hashes unchanged |
| Known credential values in source/build artifacts | Zero findings |
| Whitespace/diff check | Passed |

CI now requires both staging commands before the existing asset/hosting checks. The five packaging cases run in the existing unit step. This CI revision has not been pushed or run on GitHub. Browser acceptance was not rerun for this build/tooling-only correction; deployed browser, auth, Storage and recovery acceptance still require the user's new deployments. Prior failed deployed results remain historical evidence above. Local logs and stage identities are ignored under `.local/packaging-*` and `.local/vercel-stage/`.

## Corrected deployed acceptance — 2026-10-15

The user deployed the two reviewed source stages. The existing All Deployments protection remained enabled. Automation used authorized bypass headers in memory, restricted to each application origin; no bypass key, session cookie, password or signed capability was written into a report, browser trace or command argument. Browser contexts were disposable and used no personal profile.

| Target | Verified deployment | Uploaded stage fingerprint |
|---|---|---|
| Bun | dpl_BXJH4zUaAEBCpsDmziPrVwFjDfsJ | 88f5192fb72e29fe1e79823c4088f20b823b4b0c59d74e1571b580f065651d58 |
| Node | dpl_GJKBgR4MUC1e2BKrTKjYcGeiSvMA | 4dd08476efd7c478fbfafb366d8bc0a53d1d786e5bd0c6103d3c4ef430f5da67 |

[Actual Bun deployment](https://vercel.com/siegfrid5s-projects/dovetail-preview-bun/BXJH4zUaAEBCpsDmziPrVwFjDfsJ) and [actual Node deployment](https://vercel.com/siegfrid5s-projects/dovetail-preview-node/GJKBgR4MUC1e2BKrTKjYcGeiSvMA) both returned 200 JSON from the application. Remote build logs explicitly selected Bun for the Bun project and defaulted to Node for the staged Node project. Both function regions remain syd1. Provider patches are managed by Vercel; local Bun/Node pins were not upgraded.

The final sequence ran from 2026-10-14 21:13:52.704 UTC through 21:17:58.329 UTC (245.625 seconds; October 15 in Asia/Shanghai).

| Group | Fresh grouped checks passed | Failed | Separate earlier evidence |
|---|---:|---:|---|
| Bun application | 24 | 0 | One accepted-TOTP replay rejection passed in the earlier sequence |
| Node application | 24 | 0 | None required |
| Shared fixture preservation | 2 | 0 | None required |
| Total | 50 | 0 | One previously passed Bun check, explicitly marked in the result |

The two browser groups contain six successful Chromium contexts: member, admin and IT on each deployment. These are deployed acceptance counts, not new unit/embedded/real-Postgres suite totals or GitHub Actions results. This is not a claim that all 51 grouped checks ran afresh in one uninterrupted run.

Verified on both targets:

- Protection rejects unauthenticated access; five registered/private shell routes, static JavaScript, production CSP and JSON API 404 routing work.
- Normal member/admin/view-only authentication and IT password/secret/TOTP authentication work. Node successfully verifies the Bun-created fixture hashes using its packaged native Argon2 backend. Normal IT sign-in leaves IT lockout counters unchanged. Accepted TOTP reuse is rejected.
- Host-prefixed Secure/HttpOnly/Path=/SameSite=Lax cookies, guest-independent pre-auth CSRF, cookie-write CSRF/origin rejection, private/no-store responses, persisted digest sessions and fresh-touch throttling work.
- Admin restrictions, view-only mutation denial, public visibility filtering, module-granted admin visibility, transactional post creation, revision conflicts, authorized history/restoration and soft deletion/restoration work.
- Signed image uploads reserve both physical copies; a mismatched MIME completion fails before attachment. Verified immutable publication, duplicate completion, upload overwrite rejection, authorized byte-identical private download and public/download denial work. This run exercises image uploads, not every supported document type.
- Spoofed x-forwarded-for, x-real-ip and x-vercel-forwarded-for values do not become the logged platform client IP.
- Chromium renders the member/admin/IT views, stored markup remains literal text, mobile layout fits, and IT audit browsing works.
- Exact reviewed IT purge preserves mandatory audit rows and rejects confirmation reuse. Logout revocation is committed and clears the cookie.
- Owner-only IT reset previews before apply, revokes deployed IT sessions and preserves the IT UID, UID counters, generation and MFA replay state. No provider environment value or credential factor changed.

The first HTTP sequence completed 20 checks with no assertion failure, then stalled in Playwright hosted inside Bun on Windows. Only that test process and its own headless child were stopped. The browser driver was moved to Node, matching the repository's supported browser runner; six contexts then passed. Its interrupted result remains separate. A scratch fixture query was corrected from counters to the existing uid_counter name before that recovery check executed. No application fix, assertion weakening, timeout increase or deployment was needed during this acceptance. The Bun replay assertion was retained from the first sequence rather than spending another login allowance. The interrupted sequence's four registered posts were purged through normal IT preview/confirmation before continuing.

### Preservation and retained resources

The hosted public schema/data/policies and administrator defaults match the preparation fingerprint. The fixture still has all 16 expected grantable objects, nine RLS application tables, zero forbidden provider/PUBLIC privileges and directly administrable registered roles. Session IDs and audit session references were independently checked to contain digests only. Four disposable accounts remain; all test posts and versions were removed. Seventy-five mandatory audit rows existed at the final application checkpoint and were preserved. Data API disabling remains user-confirmed.

Three registered image intents remain delete_pending. Their combined charge is **31,457,484 bytes** (about 30 MiB), including conservative staging charges. Their still-valid signed upload capabilities require retention; deleting files or releasing charges early would invalidate the accounting guarantee. The last recorded cleanup eligibility is 2026-10-14 23:18:36.889 UTC, or 2026-10-15 07:18:36.889 Asia/Shanghai. No timestamp was shortened to manufacture a cleanup pass. Physical deletion after real expiry remains unverified.

A guarded local helper checks the exact receipt/project/owner, current ledger, private bucket creation identity and registered upload IDs before using existing bounded host cleanup. It is ignored test tooling, not an HTTP endpoint. Preview now; apply after actual expiry:

~~~powershell
cd C:\dev\dovetail
bun .local/vercel-fixture-file-cleanup.ts
bun .local/vercel-fixture-file-cleanup.ts --apply
~~~

The durable fixture, accounts, roles, bucket, sessions and logs intentionally remain available for the next rehearsal. This is not a zero-leftovers retirement result. Full retirement still requires stopping both disposable deployments before the earlier guarded bucket/schema/role cleanup.

### Remaining acceptance gates

- Coordinated generation cutover/secret rotation and same-UID handover on the actual deployments, including replacement sign-in and stale-deployment rejection. These need a separate manual Vercel environment update/redeployment; the reset check above did not perform them.
- Actual expiry-delayed file deletion, release of the retained charges, and eventual retirement of the persistent fixture.
- Remote admission-limit stress, every supported binary format, cold-start/load/cost measurements, provider quota/cache behavior and backup restoration were not established by these checks.
- GitHub Actions for the uncommitted acceptance/packaging revision remains unverified. Earlier local results and historical failed deployments remain distinct evidence. No commit, push, tag or provider environment update occurred during this run.

Sanitized evidence and reusable scratch drivers remain ignored: .local/vercel-acceptance-redeployed.json, .local/vercel-*-redeployed-build.log, .local/vercel-deployed-acceptance-final.ts and .local/vercel-browser-driver.mjs. The fixture directory contains deployed-acceptance-interrupted.json, deployed-acceptance-final.json and file-cleanup-preview.json. Private setup files remain separate and are never part of these reports.

## Reusable cleanup and cutover rehearsal

The host-only command is now `bun run preview:rehearsal`. It never changes provider environment variables, deploys, creates a web recovery route or migrates public. It uses the existing registered schema/roles/bucket, direct owner authority and separate private generation archives. Run from the protected checkout with the existing ignored owner environment. Neither serving deployment receives the direct URL.

Commands accept the fixture receipt and explicit operation:

~~~powershell
$receipt = '.local/preview-acceptance/dovetail-preview-b41caf4b9bafb8c49007b04c/receipt.json'
bun run preview:rehearsal status $receipt
bun run preview:rehearsal files $receipt
bun run preview:rehearsal files $receipt --apply
bun run preview:rehearsal prepare $receipt --operation=rotate
bun run preview:rehearsal cutover $receipt --operation=rotate
bun run preview:rehearsal cutover $receipt --operation=rotate --apply
bun run preview:rehearsal verify $receipt --operation=rotate --bun-deployment=NEW_BUN_ID --node-deployment=NEW_NODE_ID
~~~

The first prepare additionally requires --scope, --bun-project, --node-project and --uploads=ID,ID,ID. They are checked against live project/fixture identities, then registered in rehearsal.json. Only the three explicitly registered intents are eligible. An initial files preview can receive the same --uploads list before a rehearsal journal exists.

File cleanup checks database time and preserves all charges until every target capability has expired. It does not require an empty posts table. After apply it rereads lifecycle state and independently inspects both object keys; completion requires zero charges, deleted lifecycle rows and physically absent objects. Failed deletion returns its exact target IDs and retained charge. A repeated completed apply is idempotent. The private bucket and audit/lifecycle records remain. These guards support the current three-intent acceptance; unexpected additional inventory requires review rather than expansion.

### Manual provider sequence — repeat for each round

1. Prepare/inspect the public target and private generation files. Generation 1→2 rotation preserves username/password/MFA; 2→3 handover requires rotation verified first and replaces username/password/secret/seed while preserving UID. Preparation validates the replacement MFA material offline; an incoming human operator should enroll it privately in their authenticator as described in IT-OPERATIONS.md.
2. Run cutover without --apply to review. Explicit apply authenticates the current IT seat on both deployments, creates or finds the exact text/history preservation marker, obtains a fresh owner-service preview and applies its exact confirmation. The prepared receipt binds public intent; it does not reuse a confirmation made stale by baseline login activity.
3. Automation checks old-session revocation, immutable data/counters and stale-generation rejection, using the account's current username/password and the stale instance's own factors. It checks ordinary member access on both projects. Canonical-origin CSRF remains enforced even when native HTTP checks address registered immutable deployment URLs.
4. **Operator action:** privately open generation-N.vercel.env and update only its named variables in **Production** for both disposable projects. Rotation changes IT_LOGIN_SECRET and IT_CREDENTIAL_GENERATION; handover also changes IT_TOTP_SECRET. Username/password are in the private account archive, never provider variables. Keep APP_ORIGIN, SESSION_SECRET, IT_LOGIN_PATH, Storage and database settings unchanged.
5. **Operator action:** redeploy Bun and Node from their staged roots using the corrected commands above, then provide only their new IDs/URLs. Keep All Deployments protection enabled. A database cutover before redeployment deliberately causes a brief IT sign-in outage; member sign-in continues. Environment edits do not modify old deployments.
6. Run verify with both new IDs. It confirms project/alias, Ready/Production/syd1 metadata, intended build runtime, replacement authentication, immediate TOTP replay rejection, retired-factor rejection, version access, preservation and Node-driven Chromium. Each target's completed evidence is retained across an intentional rate-window pause. Only after both targets pass may handover be prepared.

Rehearsal traffic respects the existing five-attempt/15-minute IT limits. Before cutover it requires a four-login group; verification requires a three-login group per target. Inspection conservatively includes all current 15-minute admission rows because stored keys conceal scope/IP. Insufficient capacity returns waitingUntil before that group starts. Resume after the stated database timestamp; do not redeploy again, erase rate rows, raise limits or treat a waiting result as a passing test. Ordinary request deadlines remain unchanged.

The journal is credential-free. Generation-N.private.json and generation-N.vercel.env stay ignored and private; current private.json is atomically updated only after matching generation/binding/UID/recovery-audit evidence confirms the database commit. A lost response reconciles committed state without a second rotation. A process restart cannot recreate raw cookies: missing HTTP evidence is reported as incomplete rather than manufactured. status is read-only; an explicit cutover --apply can adopt an already confirmed commit without repeating it. Unexpected failed checks stop the phase for review.

After generation 3 passes, the exact preservation marker is soft-deleted and purged through IT preview/confirmation. Its audit rows survive. The two protected projects, four accounts, schema, registered roles and private bucket remain for review. No full fixture retirement or scheduler is performed. Production operators should arrange an external host invocation of bounded storage maintenance with reviewed database/Storage configuration; this rehearsal does not create that job.

### Rehearsal implementation verification

Local configured Postgres: **180 unit / 48 embedded / 69 real passed**, zero failures/skips. Without database configuration: **180 unit + 48 embedded passed**, **69 real explicitly skipped**, zero failures. New coverage adds nine unit and six shared embedded/real cases. Actual migration-backed cases cover expiry gating, post-delete accounting and preserved history, failed deletion, reference/inventory rejection, stale recovery intent and generation adoption after a lost commit response. The first referenced-file test fixture violated the existing payload constraint; its fixture was corrected to a binary payload. No production SQL/assertion was weakened.

Strict types, production assets, Bun/Node source/bundled/emitted hosting and native Argon2 checks passed. Node imports of the new CLI/browser modules are inert. CI includes their native import smoke; actual Actions for this uncommitted revision remains unverified. The current source has no new runtime dependencies or migration/lockfile changes. Live generation-2/3 results and expiry-delayed physical deletion remain pending until the staged checkpoints actually pass; append their evidence separately.

### Live checkpoint — generation 2 database cutover

The reviewed generation 1→2 owner operation committed on 2026-10-15 (Asia/Shanghai), recording mandatory it_rotate audit ID 96. All nine pre-redeployment checks passed: two baseline sessions, revocation on both targets, UID/provenance/counter/post/history preservation, stale-generation denial on both immutable deployments without changed lockout failures, and ordinary member access on both. The IT-owned preservation marker is 001-2026-10-0001::000013 and has one recoverable prior version. Its counter allocation is intentional and permanent.

The public journal is awaiting-redeployment. Only the disposable IT login secret and credential generation changed; username/password/MFA, global session secret, database credentials and Storage configuration stayed stable. Current private.json follows the confirmed generation-2 database binding, and generation-1/2 private archives remain ignored. Both active Vercel deployments still use generation 1 until the operator updates the two Production values and redeploys the prepared stages. IT login therefore fails closed on those stale deployments; ordinary login was verified working.

The prepared source stages contain 110 files each, root runtime configs and no owner/rehearsal/private files. Bun fingerprint: f62ed73f2a6cf55b10e14833f4c8a725030f698b9d97a15d20146e6f647be2d3. Node fingerprint: d95d146e14579d027a7ffa49ee1eadc1c709c20fe138466324cdd00052b04767. These stages have not been deployed by the agent.

The file-cleanup preview still reports all three intents ineligible before actual expiry, with 31,457,484 bytes retained and no deletion attempted. Generation-2 deployment/browser verification, generation-3 handover, final marker purge and physical file cleanup are not complete at this checkpoint. No prior pass is substituted for those gates. The manual request contains the exact private file location and staged deployment commands; only new deployment IDs/URLs are requested in chat.

The post-cutover inspector verified PostgreSQL 17.11, all four private account passwords/current IT binding, restricted unprepared pooled access, 16 private objects, nine RLS tables, retained owner authority and unchanged public data. Its source-fingerprint difference is expected because host tooling changed after fixture preparation; original evidence is preserved. Verification rechecks both canonical aliases together before declaring a round complete, including after a rate-window pause.


### Operator redeployment and cleanup checkpoint — 2026-10-15

The operator redeployed through the Vercel dashboard, supplying Bun `dovetail-preview-pqu4vcc5b-siegfrid5s-projects.vercel.app` and Node `dovetail-preview-node-d92obiyqo-siegfrid5s-projects.vercel.app`. Bun project/alias/Ready/Production/Sydney metadata and intended runtime checks passed; its resolved deployment is `dpl_BFDGU5WGmMsS4MwfZwm2gTDwDXJT`. The grouped `activated-bun` check failed and remains recorded as failed. Node activation was not attempted; generation-3 preparation/cutover did not occur. No automatic authentication rerun or counter reset followed.

Read-only database evidence records generation-2 successful IT issuance (audit 105), two denied replay/retired-factor attempts (106–107), history access (108), and IT log access (109). The grouped browser/preservation result is not independently checkpointed, so these rows do not establish a completed browser acceptance. The IT account remains generation 2, unlocked, with two expected failed-attempt increments from the negative checks.

Preservation diagnosis matches IT UID, creation provenance and the exact post/version marker. Account counter remains 4 and post counter 13. The original guest baseline was 3; it is now 11, matching eight existing guest sessions issued from 04:34:20.444 through 04:37:08.918 UTC before the verification invocation. This is a failed whole-counter preservation comparison, not evidence that rotation consumed account/post identifiers. No baseline or failed journal entry was overwritten. A separately approved fresh baseline/verification is needed before continuing; existing assertions, application behavior and rate limits remain unchanged.

Database-time cleanup preview found all three registered capabilities expired. The explicit apply processed/deleted all three intents with no failures: conservative retained accounting fell from **31,457,484 bytes to zero**, all lifecycle rows are `deleted`, and independent staging/final-key inspection found all objects physically absent. Bucket, lifecycle rows and mandatory maintenance audits remain. This is accounting release, not a provider-billing measurement. The protected fixture remains available for review. A subsequent idempotency apply passed with zero processed/deleted objects, zero failures, zero charges and continued physical absence. The first successful deletion result and subsequent idempotency result are both retained in ignored evidence.

Strict typechecking passed at this checkpoint. Earlier full local counts remain historical results for the tooling; no new Actions run, push, tag, deployment by the agent, public migration or provider environment update occurred.


### Reviewed fresh activation baseline

The user explicitly approved a fresh generation-2 verification baseline after the eight intervening guest allocations were identified. The original failed journal is preserved unchanged as `rehearsal-rotation-attempt-1-failed.json`; `rehearsal-rotation-attempt-2-baseline.json` records the authorization, original/new preservation fingerprints, all eight guest issuance records and both resolved deployment IDs. A guarded read-only preflight confirmed exactly account=4, guest=11, post=13 and unchanged IT UID/provenance/marker/history before updating the current journal baseline. The failed check remains in its history. No application logic, assertion, counter, rate limit or credential generation changed. Fresh verification has started; its results remain pending until recorded separately.


Fresh attempt 2 passed `activated-bun` on deployment `dpl_BFDGU5WGmMsS4MwfZwm2gTDwDXJT` in 51,797 ms (journal timestamp 2026-10-15T05:02:49.524Z). This includes replacement login, immediate replay rejection, retired-secret rejection, version access, isolated Node-driven Chromium IT/dashboard logs and the unchanged full preservation assertion against the approved baseline. The earlier failed check remains distinct history. Before Node, the existing admission check returned `waitingUntil=2026-10-15 05:15:00+00` (13:15 Asia/Shanghai); no Node login group was attempted and no rate row was reset. Resume the same verification with the same deployment IDs after the database window expires.


Final local rerun during the fresh activation window: **180 unit / 48 embedded passed**, zero failures in those tiers; the configured real tier recorded **0 pass / 69 connection failures** because the Docker Desktop Linux-engine pipe was absent and localhost:5433 refused connections (`ECONNREFUSED`). These are infrastructure failures, not a successful real-database regression result. Historical 69-pass local evidence remains separate. No tests, deadlines or assertions were changed to mask this result. The separate no-database rerun passed **180 unit / 48 embedded**, with **69 real explicitly skipped**, zero failures; durations were 19,213 / 500,656 / 191 ms for those tiers. Production client build and both offline Bun/Node source/bundle/69-file JavaScript emission plus Argon2 checks passed again.


### Generation 2 fully verified

`activated-node` passed in 49,316 ms at journal timestamp 2026-10-15T05:16:40.365Z on `dpl_7MJhfuxmzh24J1RvAqb1QdTUcDQt`. It exercised the same complete replacement/replay/retired-secret/history/Chromium/preservation assertions as Bun. The final fresh canonical-alias check for both supplied IDs passed, and rotation state is now **verified**. The fresh attempt has two successful activation groups, nine retained successful cutover groups, zero fresh failed groups, and one separately archived/historical failed Bun group from the original baseline. These are deployed rehearsal groups, not unit-test counts. Generation 2 preserves username/password/MFA; no transfer has yet been applied.


### Generation 3 preparation and preview

After rotation was verified on both targets, `prepare --operation=transfer` created the ignored generation-3 account/environment archive and verified its replacement MFA material offline. The owner preview returned exactly generation 2→3, the existing IT UID and MFA rotation enabled. No cutover occurred during preparation or preview. A read-only four-attempt budget inspection returned `allowed=false`, `resumeAt=2026-10-15 05:30:00+00` (13:30 Asia/Shanghai), with database time 05:21:36.3923+00. Application admission rows remain untouched; apply waits for natural expiry. Provider environment updates must wait until the database cutover and its checks complete. The generation-3 environment diff names only IT_LOGIN_SECRET, IT_TOTP_SECRET and IT_CREDENTIAL_GENERATION.


### Uncommitted implementation inventory

The acceptance/packaging and rehearsal work is retained for review in these non-ignored source paths; ignored credentials, journals, stages and one-use approval helper are excluded. No commit, push or tag has been made.

```text
 M .github/workflows/test.yml
 M README.md
 M docs/DATABASE.md
 M docs/HOSTING.md
 M docs/IT-OPERATIONS.md
 M e2e/lib/playwright.ts
 M package.json
 M scripts/check-hosting.ts
 M scripts/database-admin.ts
 M tsconfig.json
?? adapters/contract-tests/preview-acceptance.contract.ts
?? adapters/contract-tests/preview-rehearsal.contract.ts
?? docs/PREVIEW-ACCEPTANCE.md
?? scripts/preview-acceptance.ts
?? scripts/preview-rehearsal-browser.ts
?? scripts/preview-rehearsal-http.ts
?? scripts/preview-rehearsal-state.ts
?? scripts/preview-rehearsal.ts
?? scripts/stage-vercel.ts
?? tests/embedded/preview-acceptance.test.ts
?? tests/embedded/preview-rehearsal.test.ts
?? tests/postgres/preview-acceptance.test.ts
?? tests/postgres/preview-rehearsal.test.ts
?? tests/unit/hosting-packaging.test.ts
?? tests/unit/preview-acceptance.test.ts
?? tests/unit/preview-rehearsal.test.ts
```


### Generation 3 database cutover — awaiting operator redeployment

The reviewed same-UID handover committed once with mandatory `it_transfer` audit **123** (database timestamp 2026-10-15 05:40:24.106607+00). All **nine** cutover groups passed: two current baseline sessions, both revocations, UID/provenance/counter/marker/history preservation, both stale-generation rejections without increased lockout failures, and ordinary member access on both deployments. The IT account is generation 3 and unlocked. Username/password/login secret/MFA changed only for the disposable IT seat; global session secret, original database/Storage credentials and other accounts remain stable. Current private.json was atomically advanced after confirmed database evidence; prior generation archives remain intact.

A delayed host-tool response and clock advance were observed during the original process. Read-only reconciliation confirmed generation 3 and audit 123; the original process then completed its remaining checks. No second cutover command or database retry was issued. Host journal timestamps and database audit timestamps use different clocks, so do not subtract them to infer query latency.

The handover journal is `awaiting-redeployment`. The operator must update exactly IT_LOGIN_SECRET, IT_TOTP_SECRET and IT_CREDENTIAL_GENERATION=3 from the ignored `generation-3.vercel.env` in Production on both existing projects, then redeploy their reviewed sources. Dashboard redeploy is supported; the previous generation-2 dashboard redeploys passed both runtime checks. Keep the old deployments protected. Replacement username/password are private database account material, not Vercel environment variables. Copy new URLs without browsing application pages to minimize unrelated guest allocations. Old-generation IT login intentionally fails closed during this interval; ordinary access passed.

Once the new IDs arrive, resume `verify --operation=transfer` with both IDs. New-generation sign-in, replay/retired-password rejection, Chromium/history access, fresh canonical alias checks and final preservation-marker purge are still pending. Do not mark handover complete from the database cutover alone. The marker is deliberately retained until both runtimes verify, and all protected accounts/schema/roles/bucket/audits remain for review. No commit, push, tag or agent deployment occurred.

Credential/private-file verification again confirmed `.env` and generation-3 archives are ignored/untracked, native Node 22.20.0 imports are inert, and the credential scan found zero source/build leaks with all 18 protected hashes unchanged. Latest final-local evidence remains 180 unit/48 embedded passed plus 69 real connection failures due unavailable Docker; the no-database run is 180/48 passed, 69 explicit real skips. Historical local real-Postgres passes and current deployed checks remain separately identified.


### Generation 3 operator redeployment preflight

The operator supplied Bun `dovetail-preview-rmgnnwvwb-siegfrid5s-projects.vercel.app` (`dpl_AnXRCEPKK44kCiYurFUGnttteAey`) and Node `dovetail-preview-node-1q3hwx6v7-siegfrid5s-projects.vercel.app` (`dpl_G1ioWcfavGKhmmpDB6sqt1BKRR3M`). Before authentication, a read-only preservation comparison found guest=15 versus the cutover baseline of 11, while IT UID/provenance, account=4, post=13 and exact marker/history matched. Four stored guest rows 12–15 were issued in two pairs at database timestamps 05:46:52.645/804 and 05:48:05.344/411 UTC, after cutover and before testing. Their exact initiator is not established; valid guest issuance during a deployment interval is not counter corruption.

The same documented rebaseline procedure previously approved for intervening guest allocations was reused: preserve the entire predeployment journal as `rehearsal-transfer-predeployment-baseline.json`, validate all four rows and unchanged protected fields under the registered owner, reconcile generation 3/binding/recovery audit, and record the new baseline separately in `generation-3-verification-baseline.json`. No authentication test had failed or been attempted in this generation-3 run, and no counter, assertion, application code or rate setting changed. Deployment activation and final marker purge remain pending until the acceptance command finishes.


Generation-3 `activated-bun` passed in **59,593 ms** at journal timestamp 2026-10-15T05:53:10.179Z on `dpl_AnXRCEPKK44kCiYurFUGnttteAey`. It includes current replacement credentials/MFA, immediate replay rejection, retired-password rejection with current factors, editor history, isolated Chromium dashboard/log access and full preservation against the separately recorded fresh baseline. The next three-attempt Node group was not started: admission returned `waitingUntil=2026-10-15 06:00:00+00` (14:00 Asia/Shanghai). No rate window was reset, no failed authentication case retried, and the marker remains pending both-target verification.


A read-only resource audit before final marker purge passed at host timestamp 2026-10-15T05:55:05.266Z: generation 3, unchanged hosted public, retained owner control, three deleted lifecycle rows, zero charged bytes and **six independently inspected keys absent**. The retained fixture contained four accounts, exactly one IT, one marker post, one prior version and 113 mandatory log rows. These are before-purge counts, not the final post-purge inventory. The registered bucket identity/privacy/ceiling, complete private object inventory/defaults and nine application RLS tables passed the same preflight.


### Completed generation 3 deployed acceptance

`activated-node` passed on `dpl_G1ioWcfavGKhmmpDB6sqt1BKRR3M` in **44,340 ms**, journal timestamp 2026-10-15T06:00:37.057Z. It exercised replacement generation-3 sign-in/MFA, immediate replay rejection, retired-password rejection using current factors, history access, isolated Node-driven Chromium IT/dashboard logs and the full unchanged preservation check. Both canonical aliases were then rechecked together against the supplied IDs. Transfer state is **verified**. The runner subsequently authenticated within the available budget, soft-deleted exactly the recorded marker with its current revision, obtained the IT cleanup preview and confirmed that exact selection. The marker purge receipt is true. Final post-purge inventory is recorded separately after read-only confirmation.

Across both rounds, the journal retains **22 successful check groups** (nine cutover plus two activation per round) and **one historical failed generation-2 activation group** from the original guest-counter baseline. No historical failure was erased; the passing groups used documented, separately preserved predeployment baselines after accounted guest issuance. Natural admission-window pauses were resumed without resetting rates or repeating a failed authentication group automatically. These are grouped rehearsal checks spanning operator checkpoints, not a single uninterrupted test-suite run.

The credential-free `rehearsal.json`, immutable original baseline/failure archives and the final resource-audit reports remain ignored. Generation-specific private account/environment archives stay separate. The old deployments remain protected; neither the agent nor this tooling updated provider environment variables or created a deployment. The operator performed both rounds through Vercel. No hosted public migration, account/schema/role/bucket retirement, scheduler, dependency or application-policy change was made.

Deployment factor coverage is precise: secret-only rotation checked retired secret rejection; handover checked retired password rejection with current secret/MFA, new-seed success and new-seed replay rejection. Both cutovers checked old-generation instances using their own factors and the current database account credentials, including unchanged lockout counters. Independent single-factor retired-MFA and generation-2-secret negative probes on generation-3 instances were not separately executed. Existing unit/shared factor checks remain distinct evidence.


### Final retained-fixture confirmation

The post-purge read-only audit passed at host timestamp 2026-10-15T06:03:07.867Z: generation **3**, unchanged public and retained owner administration, four accounts/exactly one IT, **zero posts and zero versions**, **122 mandatory audit rows**, three deleted storage lifecycle rows, **zero charged bytes** and **six physical keys absent**. The marker soft-delete and permanent purge were recorded as mandatory audits **142** (`deleted`) and **143** (`post_purged`); creation/update/history audit rows survived alongside recovery audits **96** (`it_rotate`) and **123** (`it_transfer`). UID counters remain account=4, guest=15, post=13; consumed allocations were not reset after cleanup. Private bucket and registered schema/roles remain for review.

All current deployment IDs, phase results, account/generation archives and original comparison baselines remain preserved in the ignored receipt directory. The source inventory above remains 26 changed non-ignored source/documentation paths; scratch approval/audit helpers remain ignored. No application source, migration, dependency or test assertion was changed during the live continuation. The final revision is deliberately uncommitted; no push, merge, tag or deployment by the agent occurred.


### Local real-Postgres verification gap closed

At the user's request to cover the remaining local/CI gaps, Docker Desktop was available. `docker compose up -d --wait postgres` started the existing optional local container and its health check passed. The server reports **17.11 (Debian 17.11-1.pgdg13+2)**. The entire real tier ran once against localhost:5433 in isolated schemas with **CI=true**, standard deadlines and hosted credential variables removed: **69 pass / 0 fail / 0 skip**, **103,254 ms** wrapper duration (Bun reports 103.18 s), host timestamp 2026-10-15T06:10:10.168Z. No test/timeout/assertion change, retry loop, database reset, hosted connection or credential change was used to obtain the result. The earlier 69 connection failures remain historical evidence of the stopped Docker engine.

The exact ignored result is `.local/preview-real-gap-recheck.json`, with a separate complete log. This closes the fresh local real-Postgres regression gap; preceding same-code unit/embedded, build, type and Bun/Node compatibility passes remain separate executions. GitHub CLI is authenticated and no PR exists for `codex/isolated-preview-acceptance`. Actual CI is still pending publication. The prior instruction to leave changes uncommitted is being respected until the user approves the concrete commit/push/PR step; nothing is staged, committed or pushed here.


### Publication authorization

After the fresh 69-pass local real tier and safety review, the user approved five logical commit groups: hosting/packaging, preview fixtures, rehearsal tooling, commands/CI, and documentation. Publish `codex/isolated-preview-acceptance` normally and open a PR into private `Siegfrid5/Dovetail` main, then watch all required checks. Leave the PR unmerged and create no tag. Any failing CI requires sanitized failure evidence and a proposed fix for user approval before further pushes. Earlier uncommitted checkpoints above remain historical evidence; actual CI will be recorded only after it runs.


### GitHub Actions verified — published implementation

PR **[#12](https://github.com/Siegfrid5/Dovetail/pull/12)** remains open and unmerged in the private repository. All five implementation/documentation commit groups were pushed normally; the tested code head is **9db04142703268c3d40716aa803dcbcf076d090c**. Both first-attempt workflows completed successfully, with no skipped tests, failure retry, assertion relaxation or fix push:

| Actual CI evidence | PR run | Push run |
|---|---:|---:|
| Unit, including required Node compatibility | 180 passed / 0 fail | 180 passed / 0 fail |
| Embedded Postgres | 48 passed / 0 fail | 48 passed / 0 fail |
| Real Postgres 17 service | 69 passed / 0 fail / 0 skip | 69 passed / 0 fail / 0 skip |
| Chromium browser acceptance | 7 passed | 7 passed |
| Strict types and production client build | Passed | Passed |
| Bun/Node staging, source/bundle/emitted-JS/Argon2 | Passed | Passed |
| Final native Node TypeScript imports | Passed | Passed |

- [Pull-request run 38691365586](https://github.com/Siegfrid5/Dovetail/actions/runs/38691365586): unit 4.93 s, embedded 77.35 s, real 22.55 s, browser 17.1 s.
- [Push run 38691335173](https://github.com/Siegfrid5/Dovetail/actions/runs/38691335173): unit 4.32 s, embedded 57.74 s, real 21.20 s, browser 13.5 s.

Linux CI required Node 22.20.0 and passed Bun↔Node password verification, missing optional-backend behavior, Web Crypto session digest/CSRF compatibility, native import inertness and the emitted JavaScript packaging checks. These are actual GitHub results, separate from local 69-pass regression and deployed rehearsal evidence. Sanitized extracted summaries and complete logs remain ignored under `.local/ci-RUN_ID.*`. CodeRabbit also reported success at this checkpoint.

This documentation-only follow-up records those completed runs; it changes no executable source or test and will receive its own normal CI checks. The run links above identify the exact implementation SHA they verified; consult PR checks for subsequent documentation-head results. No merge or tag is authorized or performed. Historical pending/uncommitted statements above describe their earlier checkpoints and are preserved rather than rewritten as passes. Remaining production load/cost, quota accounting, backup restoration and the separately listed factor-probe limits remain open.
