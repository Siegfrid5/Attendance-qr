# Verify this version on hosted infrastructure

This runbook targets the default Vercel + Supabase stack. The steps below prepare independent
integrated/local Bun and Node test deployments; those two projects are runtime alternatives,
not a wireless site/head pair. For wireless use [Overwatch deployment](OVERWATCH-DEPLOYMENT.md)
for separate SQL roles, secrets, owner policy and the explicit direct/Cloudflare profile.
The [2026-11-03 hosted record](OVERWATCH-HOSTED-VERIFICATION.md) describes what actually
passed on the disposable direct pair and what remains unverified. A runbook is not evidence
that every step has run on a given revision.

## Latest Supabase-only verification

On 2026-11-10, application commit `798b2a6816663a7ab1457e733ce768300555e7c8`
passed the isolated SQL batching contract (52 assertions) and 19 Supabase-backed
application/Storage checks on PostgreSQL 17.11 over TLS. The application ran locally
against hosted SQL/Storage; this was not a Vercel deployment or browser run.

The checks covered restricted pooler access, grants/RLS, parameterized unprepared queries,
login/session/CSRF, IT MFA and replay rejection, revocation, revisions/visibility, actual
pooled four-query listing, private uploads/downloads, retained history, quotas and cleanup.
Disposable SQL fixtures and the private bucket were removed with zero cleanup errors;
the existing public schema/data snapshot was unchanged. Credential-free raw evidence
and recovery receipts remain in ignored operator files.

The verification runner corrected the old nine-table assertion to derive the current
ten-table inventory, and included an additional pooled batching check. The standard
Storage harness now derives that inventory too and reports Data API status as unverified.
The application source was unchanged during the run. Its source fingerprint was
`01cbb9bee4ec42cb2a777980e1ed99f8dcce159b8d6e10c2b11f13bcbd85379f`.

PR #18 CI passed Vercel staging and asset packaging, Bun/Node hosting smoke tests,
and browser acceptance with isolated fixtures. [GitHub Actions run](https://github.com/Siegfrid5/Dovetail/actions/runs/42709616884)

Verification on a live Vercel deployment, including browser checks, remains pending.
Hosted wireless-specific acceptance and provider Data API configuration/HTTP-denial checks
also remain pending for this revision. Older hosted records apply to their recorded revisions.

## 1. Save an identifiable version

Commit and push the reviewed changes on a feature branch first. This gives the verification
a GitHub commit and CI result. A CLI source deployment can also upload a local snapshot;
GitHub push is not a technical deployment prerequisite.

From the owner checkout, review only the intended changes on a `codex/` feature branch:

~~~powershell
git branch --show-current
git status --short
git diff --check
git diff --stat
# Stage explicit reviewed paths; never add private operator files.
git add -- REPLACE_WITH_REVIEWED_PATHS
git diff --cached --check
git diff --cached --name-only
git diff --cached
git commit -m "Describe the reviewed change"
git push -u origin HEAD
$releaseCommit = git rev-parse HEAD
git status --short
~~~

Stage only the reviewed work. Keep credentials, .env files, .local artifacts, test receipts,
provider configuration state and node_modules out of Git. The status after committing
should be clean. Record the full commit and wait for GitHub Actions for that exact revision.
A connected hosting service may build pushed branches automatically; identify that
integration separately from the explicit deployments below.

The final Overwatch code revision `bd3ac4d9bf442e0cb795fd08c12f6f4f6ab94068` passed remote
CI: 184 unit, 62 embedded, 81 real PostgreSQL and 9 browser cases, plus types, API drift,
builds and Bun/Node compatibility. See the [exact run and hosted scope](OVERWATCH-HOSTED-VERIFICATION.md).
For later changes, record the new commit and its own result rather than reusing these counts.
The dated integrated evidence in PREVIEW-ACCEPTANCE.md belongs to earlier revisions.

## 2. Prepare isolated provider resources

Use a disposable Supabase PostgreSQL 17 project and two dedicated Vercel test projects,
one for Bun and one for Node. Keep their data, bucket, accounts and secrets separate from
a customer's live application. Enable Vercel Authentication for All Deployments, including
the test projects' canonical domains.

The existing preparation tool requires these inputs in a private local operator environment:

- SUPABASE_TEST_PROJECT_REF and matching HTTPS SUPABASE_URL.
- DATABASE_URL_DIRECT: the project's direct postgres administrator endpoint on port 5432
  with sslmode=require; the operator needs direct connectivity and role-creation authority.
- DATABASE_URL: the matching transaction-pooler template on port 6543 with sslmode=require.
  The tool generates a new restricted runtime login for the actual deployment.
- SUPABASE_STORAGE_SECRET_KEY: the server Secret API key expected by the tool, not a
  publishable key or an S3 credential.

Confirm the project's unused Data API is disabled. Keep owner credentials local; copy no
secrets into this guide, Git, command arguments, browser traces or evidence reports.
See [database requirements](DATABASE.md) and [fixture preparation](PREVIEW-ACCEPTANCE.md).

With those private inputs available to Bun:

~~~powershell
bun run preview:acceptance prepare
bun run preview:acceptance prepare --apply
~~~

The first command previews the plan. Apply creates unique schema/roles, a private bucket
with an enforced file ceiling, disposable accounts and a source-bound recovery receipt.
It applies the checked-in migration history through 0013 only to that new schema,
grants restricted runtime privileges, synchronizes modules and bootstraps its single IT seat.
Existing public application tables are outside this setup.

This helper prepares an integrated/local fixture. It rebinds `dovetail_server` policies to
the disposable runtime with `USING (true) WITH CHECK (true)`; it does not provision wireless
isolation. Do not change only the mode environment and deploy that role as a public wireless
site. Wireless requires restoring the migration-defined duty policies, their reviewed
runtime-readable policy grants, and a separate head role before owner cutover. Verify the
effective site/head SQL identities and provider exposure before serving. The direct hosted
record used a separately reviewed fixture configuration; no reusable wireless preparation
command is supplied by this helper.

Use the actual receipt path returned by preparation:

~~~powershell
$receipt = 'D:\dove\.local\preview-acceptance\REPLACE_WITH_GENERATED_BUCKET\receipt.json'
bun run preview:acceptance inspect $receipt
~~~

Inspection must confirm the expected project, unchanged public baseline, current ledger,
restricted pooled runtime, private bucket and private object/default privileges. A successful
inspection verifies hosted infrastructure preparation; deployed HTTP behavior is checked below.

For the separate Supabase-backed storage/application contract, the existing command is:

~~~powershell
bun run verify:phase5
~~~

It includes the hosted Storage contract and creates its own disposable fixtures. It exercises
the application locally against hosted services; it does not test Vercel routing or runtime
packaging. Retain its sanitized report and inspect any cleanup receipt after failure.

## 3. Configure the two protected Vercel projects

Create or select only the two dedicated test projects. Record their project IDs, names,
team/scope and actual canonical HTTPS origins. The existing cutover rehearsal expects
https://<project-name>.vercel.app and syd1; select compatible test projects/regions if using it.
Review region proximity to the test database as described in [hosting](HOSTING.md).

Preparation writes sensitive private.json beside the receipt. Privately copy only its
environment entries into each matching Vercel project's server environment. Account passwords
in the separate accounts section are browser-test inputs, not deployment environment variables.

Set APP_ORIGIN separately to each project's verified, stable canonical HTTPS origin.
Use the protected test projects' Production environment for the --prod commands below.
The remaining generated values include:

- Restricted DATABASE_URL, DOVETAIL_DATABASE_SCHEMA and DATABASE_POOL_SIZE=1.
- DOVETAIL_STORAGE_ADAPTER=supabase and the generated private bucket configuration.
- SESSION_SECRET and independent IT_LOGIN_PATH, IT_LOGIN_SECRET, IT_TOTP_SECRET and generation.
- NODE_ENV=production and DEV_INSECURE_LOCALHOST=false.
- DOVETAIL_OVERWATCH_MODE=local and DOVETAIL_RUNTIME_DUTY=site for these integrated tests;
  optionally pin DOVETAIL_INSTALLATION_ID to the inspected policy UUID. Do not set a wireless
  gateway or audience on this local runtime.

Keep DATABASE_URL_DIRECT, provisioning/test credentials and the operator's original environment
out of serving functions. No private value belongs in VITE_* variables. Deploy again after an
environment change; an existing deployment does not establish that the new values took effect.

For an existing installation instead of a fresh isolated fixture, review the retired config
keys in [architecture](ARCHITECTURE.md#domain-modules-and-diagnostics) and follow the separate
[migration/backup procedure](MIGRATIONS.md) before serving this code. Builds do not migrate.

## 4. Stage the exact source and deploy

Use a private local Vercel CLI installation, matching the existing rehearsal's expected path.
Install a reviewed CLI version and record the installed version with the acceptance evidence:

~~~powershell
$vercelVersion = 'REPLACE_WITH_REVIEWED_CLI_VERSION'
npm install --prefix .local/vercel-cli --no-save "vercel@$vercelVersion"
$vercelCli = Join-Path (Get-Location) '.local/vercel-cli/node_modules/vercel/dist/index.js'
node $vercelCli --version
node $vercelCli login

bun --no-env-file run stage:vercel bun
bun --no-env-file run stage:vercel node
$bunStageInfo = Get-Content .local/vercel-stage/latest-bun.json -Raw | ConvertFrom-Json
$nodeStageInfo = Get-Content .local/vercel-stage/latest-node.json -Raw | ConvertFrom-Json
$bunStage = $bunStageInfo.directory
$nodeStage = $nodeStageInfo.directory
~~~

The CLI must support the documented --project and protected curl commands. The source stages
exclude credentials, .git, owner tools, migration SQL, tests, dependencies and old build output.
Record both fingerprints. Re-stage after any application change. Node's staged root vercel.json
must be the Node configuration without bunVersion; using the original checkout with only
--local-config vercel.node.json is insufficient for this repository's recorded packaging issue.

Set these to the dedicated test project identities verified in the dashboard:

~~~powershell
$team = 'REPLACE_WITH_TEAM_SLUG'
$bunProject = 'REPLACE_WITH_BUN_TEST_PROJECT'
$nodeProject = 'REPLACE_WITH_NODE_TEST_PROJECT'
$releaseCommit = git rev-parse HEAD

node $vercelCli deploy --cwd $bunStage --project $bunProject --scope $team --local-config (Join-Path $bunStage 'vercel.json') --prod --yes --meta "dovetailCommit=$releaseCommit"
~~~

Check the Bun deployment's actual build, selected runtime, startup and canonical domain first.
Then deploy the Node stage:

~~~powershell
node $vercelCli deploy --cwd $nodeStage --project $nodeProject --scope $team --local-config (Join-Path $nodeStage 'vercel.json') --prod --yes --meta "dovetailCommit=$releaseCommit"
~~~

Here --prod selects the canonical domains of the two isolated test projects. Verify the
project/scope before invoking it. Vercel also labels a new project's first deployment as
production. All Deployments protection must cover those domains throughout acceptance.
Retain both deployment IDs/URLs and confirm Node actually selected Node 22 and its native
Argon2 backend. A Ready build alone is not a runtime acceptance pass.

## 5. Check deployed behavior on both runtimes

Use the deployed application and disposable accounts. Keep provider protection enabled;
use authorized browser access or vercel curl for protected endpoints. Scope any automation
bypass to the verified origins and keep its credentials out of reports.

Record a pass/fail and sanitized evidence for each check:

1. Routing and assets: home, news, sign-in, the private IT page, API JSON responses, asset
   files, canonical HTTPS origin and expected caching/security headers.
2. Authentication: normal login, IT password + independent secret + TOTP, replay rejection,
   Secure/HttpOnly host cookies, CSRF/origin enforcement and committed session revocation.
3. Authorization: guest read-only behavior, configured admin/module limits, member ownership,
   admin denial of IT logs and full IT module access. Check that changing an account's role
   preserves its UID and current cross-member access no longer depends on its historical prefix.
4. Content/history: create/edit, stale-revision rejection, soft deletion, restoration and
   IT access to history/diagnostic logs. Retain required audits.
5. Storage: private upload/download, actual MIME/size rejection, immutable publication,
   signed URL expiry, retained-file references and quota accounting on the real provider.
6. Diagnostics: exercise one controlled server failure in the isolated preview, obtain its
   request reference and find the matching Overwatch row. Confirm safe classification and
   absence of exception text, request bodies and credentials. Use the bounded probe below;
   do not add an always-enabled public crash endpoint to the release.
7. Navigation: desktop/mobile layout, sign-in return navigation and ordinary module actions.
   Audit observers must not redirect the browser.
8. Domain modules: if the deployed application contains one, exercise its relational records,
   configured scope, IT inspector, revocation and audit rollback. The default release contains
   scaffolding, not a production store/records module. Mark this hosted case not exercised
   when no domain fixture is deployed; the local relational fixture is not hosted evidence.
9. Provider behavior: trusted platform IP handling, cold/warm starts, pooler reconnection
   and Node native password hashing. Record observed behavior without inventing load guarantees.

For this revision, an unregistered module lookup follows the sanitized server-error path in
server/routes/posts.routes.ts and ModuleRegistry.get. After confirming no module is named
hosted-diagnostics-probe, request it once on each protected test deployment:

~~~powershell
$bunOrigin = 'https://REPLACE_WITH_VERIFIED_BUN_CANONICAL_DOMAIN'
$nodeOrigin = 'https://REPLACE_WITH_VERIFIED_NODE_CANONICAL_DOMAIN'
$probePath = '/api/modules/hosted-diagnostics-probe/posts'
node $vercelCli curl $probePath --deployment $bunOrigin --project $bunProject --scope $team
node $vercelCli curl $probePath --deployment $nodeOrigin --project $nodeProject --scope $team
~~~

This writes only diagnostic records. Expect a sanitized error with a generated requestId,
then sign into each project's Overwatch and match that ID to target_uid. The module context
is null because the requested module is unregistered; no caller-supplied module or identity
is trusted. If a later revision returns 404 instead, use a reviewed private fault-injection
harness and record that difference. This probe does not establish domain-controller failure
coverage or sustained-load behavior.

For database/Storage identity verification after the HTTP checks:

~~~powershell
bun run preview:acceptance inspect $receipt
~~~

An observation about one runtime or one deployment must not be copied as a pass for the other.
Store commit, source/stage fingerprints, deployment identities, runtime versions, test outcomes
and remaining gaps in a new credential-free acceptance record. Historical reports are references.

## 6. Recovery, expiry cleanup and completion

For IT reset, coordinated generation rotation and same-UID handover, follow
[IT operations](IT-OPERATIONS.md) and the existing
[cutover rehearsal](PREVIEW-ACCEPTANCE.md#reusable-cleanup-and-cutover-rehearsal).
The first rehearsal preparation requires the team, both project names and exactly three
registered upload IDs. The runner enforces their identities and expects the private CLI
installation above. Never substitute historical fixture paths or deployment IDs.

Preview physical file cleanup, then apply only after the real capabilities have expired.
Keep charged bytes/references until deletion succeeds. Do not edit expiry timestamps to
manufacture a hosted expiry-cleanup pass.

Stop serving the disposable deployments before retiring their schema/roles/bucket:

These cleanup commands cover the integrated fixture's registered resources. A separately
provisioned wireless head role/project must be explicitly inventoried, fenced and retired
through reviewed owner/provider operations; this helper does not track that extra role.

~~~powershell
bun run preview:acceptance cleanup $receipt
bun run preview:acceptance cleanup $receipt --apply
~~~

Retain the sanitized acceptance record and any required recovery receipt. Production promotion,
custom-domain behavior, backup restoration, sustained load and cost validation are separate
decisions; report any untested item explicitly.

## Provider references

Checked while preparing this runbook:

- [Vercel source deployment and first-deployment behavior](https://vercel.com/docs/cli/deploy).
- [Vercel CLI project/scope/source-directory options](https://vercel.com/docs/cli/global-options).
- [All Deployments protection](https://vercel.com/docs/deployment-protection).
- [Vercel environment scopes](https://vercel.com/docs/environment-variables).
- [Protected HTTP checks with vercel curl](https://vercel.com/docs/cli/curl).
- [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres).
