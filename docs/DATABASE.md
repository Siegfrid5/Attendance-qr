# Database setup and portability

Use postgres.js with Drizzle on both Bun and Node. No Bun SQL dependency or Supabase SDK
is required. Node 22.20+ can import the adapter and migrations; use Bun for the project's
scripts/tests. Connection construction is isolated in the Postgres adapter so another driver
can replace it without changes to the UID engine.

## Current schema and deployment boundary

The current schema has ten application tables, all with RLS: `accounts`, `modules`, `posts`,
`versions`, `sessions`, `logs`, `uid_counter`, `storage_objects`, `rate_windows` and `overwatch_policy`.
Together with the owner-only migration ledger, two sequences and eight routines,
the repair inventory contains **21 independently grantable objects**. Migrations 0009–0013
add installation policy, session bindings, runtime duty/RLS, audit provenance and IT upload
authority and an explicit direct/Cloudflare gateway profile. Policy remains SELECT-only
for serving roles; 0007 added credential generations.
Drizzle definitions live in `db/schema/index.ts`; migrations,
snapshots and journal live under `db/migrations/`. Private file bytes live in the selected
Storage adapter, not in Postgres payload columns or provider-managed storage tables.

The throwaway hosted application's `public` schema remains at its historical 0004 checkpoint
(14 objects). The [2026-11-03 direct wireless fixture](OVERWATCH-HOSTED-VERIFICATION.md) uses
a separate schema through 0013, with actual site/head SQL isolation checked. The
[older integrated previews](PREVIEW-ACCEPTANCE.md#current-verified-outcome) retain their
recorded schema versions. Acceptance does not upgrade hosted `public`. Historical sections below retain
the object/test counts and pending work at their recorded checkpoints. A production upgrade
remains a separate reviewed operator step; see [migrations](MIGRATIONS.md).

## Supabase URLs

Copy endpoints from Supabase's Connect panel; do not construct a pooler hostname from a
region name. `DATABASE_URL` should use the **transaction pooler**, normally port 6543,
with the restricted runtime role. The adapter sets `prepare: false`, `max: 1`, and finite
connection/idle timeouts. Do not call Drizzle's explicit `.prepare()` or depend on session
SETs, temporary tables spanning transactions, or session advisory locks on this connection.

`DATABASE_URL_DIRECT` uses the **direct connection**, normally `db.PROJECT_REF.supabase.co:5432`,
with migration-owner credentials. Migrations require this variable and never fall back to
`DATABASE_URL`. The runner uses a dedicated connection and transaction-scoped migration lock.
Even on a local database, supply this explicit variable. A local direct address may be the
same endpoint as runtime, but production credentials must still have separate privileges.

Supabase direct endpoints normally require IPv6 unless the project has its IPv4 add-on.
Run migrations from an IPv6-capable environment or provision direct IPv4 access; this project
does not silently substitute a transaction/session pooler for a direct migration endpoint.
Runtime transaction pooling supports IPv4. See [Supabase connection documentation](https://supabase.com/docs/guides/database/connecting-to-postgres)
and [prepared statements](https://supabase.com/docs/guides/troubleshooting/disabling-prepared-statements-qL8lEL).

## Runtime role

Provision a dedicated site login named `dovetail_runtime`, using an owner connection and a
secret supplied outside Git. Current RLS derives its effective duty from owner-controlled
Overwatch policy. In wireless mode the site cannot read IT authentication, private sessions
or protected IT audits; a separately provisioned head role receives active management
authority. In headless mode all application IT authority is disabled. RLS does not replace
server authorization. Provider roles receive no application-object grants. The hosted
Data API probe returned HTTP 503/PGRST002, so intentional HTTP denial remains unverified;
see [the exact evidence](OVERWATCH-HOSTED-VERIFICATION.md).

After migrations, use the owner tool so role creation and retained administrative authority
are verified in one transaction. Supply DATABASE_RUNTIME_PASSWORD privately in the environment
and run:

```sh
bun run db:admin provision-runtime
bun run db:admin check
```

Configure the generated login's password in the restricted transaction-pooler URL privately.
The agent's replacement-project setup generated a new password and updated ignored .env without
printing it. The CLI itself never prints, persists or overwrites passwords; it refuses an
existing runtime role. See the owner-tools section for password requirements and recovery.

For wireless head provisioning use `bun run overwatch provision-head` and the reviewed
owner mode preview/apply from [Overwatch deployment](OVERWATCH-DEPLOYMENT.md). Do not
reuse the site login or manually add unrestricted IT policies. Both roles can connect to
one Supabase database; owner credentials and the migration ledger stay host-side.

For review, these are the intended object grants on the already-provisioned site role; this
SQL is an inventory reference, not a replacement for the transactional provisioning command:

```sql
GRANT USAGE ON SCHEMA public TO dovetail_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  accounts, posts, versions, modules, sessions, storage_objects, rate_windows TO dovetail_runtime;
GRANT SELECT, INSERT ON logs TO dovetail_runtime;
GRANT SELECT ON overwatch_policy TO dovetail_runtime;
GRANT EXECUTE ON FUNCTION overwatch_runtime_duty() TO dovetail_runtime;
GRANT SELECT, UPDATE ON uid_counter TO dovetail_runtime;
GRANT USAGE, SELECT ON SEQUENCE public.logs_id_seq, public.versions_id_seq
  TO dovetail_runtime;
```

If PUBLIC already grants schema/database CREATE, runtime provisioning refuses it transactionally.
Review the effect on other users before explicitly revoking those broad grants; the tool does
not silently change unrelated schema/database access. Owner administration of the runtime role
uses ADMIN TRUE, SET TRUE and INHERIT FALSE and never grants the runtime role authority over the owner.

Do not grant runtime schema ownership, CREATE, TRUNCATE, migration-ledger access, role
membership, or log UPDATE/DELETE. It cannot disable triggers or RLS. With Supabase's shared
pooler the login username is `dovetail_runtime.PROJECT_REF`. Provider-defined anonymous
and authenticated roles must retain no grants on these tables. The migration runner now
revokes PUBLIC and existing anon/authenticated/service_role grants on its explicit Dovetail
object inventory: tables, sequences, trigger functions and the migration ledger. This runs
inside the same transaction as migrations and ledger writes, including an invocation with
no pending migrations. A failure rolls everything back; no migration history is rewritten.

Run `bun run db:migrate` with owner credentials to repair reintroduced grants. Runtime grants
are preserved. Provider-managed objects and other creators' defaults are untouched. Migration
0004 now hardens the creating owner's table/sequence/routine defaults in the application schema
and removes that owner's global PUBLIC routine EXECUTE default. Existing grants outside the
Dovetail inventory remain unchanged.
When adding a migration, extend the inventory in scripts/migrate.ts; the shared embedded and
real-Postgres contract compares it with objects created in an isolated schema and fails if
an object is missing. That contract also simulates provider defaults, checks repeat repair,
transaction rollback, migration-ledger protection and preservation of unrelated grants.

Disable the unused Data API in Supabase's dashboard as an additional boundary. This does not
disable direct SQL or the transaction pooler. Do not substitute owner credentials for the
restricted runtime login. Require client TLS using `sslmode=require` in both endpoint URLs.
On pooled connections, `pg_stat_ssl` describes the pooler-to-Postgres hop; it does not prove
the client's TLS state. See [Supabase API security](https://supabase.com/docs/guides/api/securing-your-api).

Privileged owner credentials are for migrations and explicit host maintenance only. Never
use them for web requests. See [log retention](LOG-RETENTION.md) for the bounded exception
to append-only enforcement.

## Tests

Docker Compose and the CI service both pin **`postgres:17`** (major 17). On 2026-10-13,
both earlier throwaway Supabase projects reported **17.11**; the new active project
`kibwubxqbiciflunmfvd` also reported **17.11** on 2026-10-14, matching that major.
This verifies this project's version, not the version of any future production project. See [Supabase upgrades](https://supabase.com/docs/guides/platform/upgrading)
and [Postgres 17 release notes](https://github.com/orgs/supabase/discussions/35851).
When creating the Supabase project, run `SHOW server_version;` and confirm its major
matches both image pins before deployment. Minor image updates within major 17 are allowed.

The embedded test driver is dev-only PGlite 0.5.8 (Postgres 18.3) behind the same migration
runner. It supports constraints and PL/pgSQL triggers but has one connection. Independent
connection contention is tested only with `TEST_DATABASE_URL`. Tests create random schemas
and require schema creation/drop plus role creation/drop and `SET ROLE` permissions. Use
a dedicated test cluster/login: the restricted-role contract creates passwordless NOLOGIN
roles, never copies application credentials, and uses `SET LOCAL ROLE` in each transaction.
It removes its role grants and only roles it created; a pre-existing `dovetail_runtime`
role must already have NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT and NOBYPASSRLS.
On hosted Postgres, CREATEROLE does not necessarily permit switching into the newly
created role. Fixtures explicitly grant their owner SET membership, without INHERIT, only
for roles they created. Pre-existing runtime roles need owner-authorized SET membership
provisioned separately; fixtures never reset their credentials or grant themselves access
to a pre-existing role. For high-latency hosted tests, `TEST_DATABASE_TIMEOUT_MS` accepts
30,000-600,000 ms (default 30,000); it adjusts test deadlines, not production policies.
Tests do not modify existing application schemas or use cluster-wide `DROP OWNED`.
Both embedded and real tiers assert actual restricted identities, schema/DDL denial,
protected-table truncation denial, IT protection, log immutability and anonymous RLS.
PGlite's initial superuser is explicitly switched to a restricted role for these checks.
Drizzle generates public-qualified foreign-key targets by default. Before checking in a new
migration, make those targets schema-relative, as in 0000, so the same SQL runs inside an
isolated test schema. The embedded contract deliberately uses a non-public schema and
asserts that no tables were created in public, catching qualification regressions offline.
Pooled query/transaction-lock checks passed on earlier recorded revisions; see PHASE-3.md
and the dated replacement-project sections below for their exact scope. Their counts are
historical. Phase 4 has 37 local real-tier cases and a separate ten-check hosted Storage
contract; results and remaining production checks are recorded in PHASE-4.md.

## Phase 2 account transactions and username upgrade

The new 0002 migration replaces the case-sensitive username constraint with an unconditional
unique index on `lower(username)`. Deleted accounts retain their names. It checks existing
collisions first and fails with a repair message; the migration batch rolls back, preserving
the old constraint and history. Resolve collisions deliberately with maintenance credentials,
then retry. Phase 1 SQL and snapshots are unchanged. Lowercasing follows the database locale;
this does not merge visually similar Unicode characters or perform general Unicode case folding.

Transaction callbacks now expose `nextCounter(name)` alongside execute/db. The account service
uses this counter after authorization, validation and uniqueness/slot checks, in the same
transaction as account insertion, audit and revocation. A rejected/rolled-back creation does
not consume a number. Standalone adapter counters still commit separately. Never derive
numbers from account counts or recycle a committed identifier.

The mutation lock is `pg_advisory_xact_lock(hashtext(current_schema()),
hashtext('dovetail account mutations'))`. It releases on commit/rollback and uses no
session-level state. Eight-connection tests verify contention on local Postgres 17.
**Actual transaction-pooler advisory locking, prepare:false runtime queries, direct
migrations and version 17.11 were verified on the throwaway project on 2026-10-13.**
This does not establish arbitrary query-pipelining or production-host compatibility.

Argon2id defaults to m=65536 KiB, t=2, p=1: roughly 64 MiB working memory per concurrent hash,
plus Bun/Node/application overhead. Async execution avoids blocking the event loop but does
not remove memory/CPU costs. Account writes are serialized; future concurrent logins can
multiply memory demand. Measure latency and concurrency on the chosen serverless deployment.
Do not lower costs below config validation's security floor (19456 KiB and two iterations).

Local Windows/Bun 1.3.14 measurement (five sequential operations after warmup): median
hash 85.1 ms and verify 87.6 ms at the default settings. This is a local observation, not a
serverless latency guarantee; concurrent work, cold starts and provider CPU limits change it.

## Phase 3 sessions, retention and size budgets

Migration 0003 adds log class/kind and retention/guest-expiry indexes; older SQL/snapshots
are untouched. Existing logs default to mandatory/legacy. Sessions store SHA-256 token
digests rather than bearer credentials. Runtime privileges remain unchanged.

Session issuance/revokeAll use transaction-scoped account advisory locking. Fresh validation
uses a new READ COMMITTED joined statement with no row locks. Due touches lock account
FOR SHARE before session FOR UPDATE, then recheck expiry/revocation/account status and role.
These contracts passed against Supabase 17.11 across full/targeted reruns. Separate
restricted-login pooled checks verified the lock/validation path; see PHASE-3.md.

Use bun run maintenance with separate DATABASE_URL_DIRECT credentials; no pooled/runtime
fallback exists. Log retention has short transaction-local lock/statement timeouts and
bounded deletion with transactional guard restoration. The statement timeout bounds each
server statement, not total transaction wall time; run maintenance near the database to
reduce network waits while the table lock is held. See LOG-RETENTION.md.

Budget reporting compares pg_database_size(current_database()) to the soft cap and lists
Dovetail table/index sizes separately. Provider accounting can differ and must be measured.
400 MiB is a starting threshold including non-Dovetail usage, not a promised available
application budget. Exceedance reports overBudget without blocking writes or deleting data.

Deleting rows does not guarantee an immediate drop in physical database size; routine vacuum
primarily enables reuse. The maintenance command does not rewrite tables or run VACUUM FULL.
See [Postgres vacuuming](https://www.postgresql.org/docs/17/routine-vacuuming.html).

## Supabase verification checklist

Use a **throwaway Supabase project**, never production. The active verification project is
`kibwubxqbiciflunmfvd`, Sydney, PostgreSQL 17.11. The user retired the preceding
`zciukyvizcytlxoezjfq` project. Earlier `fxozlkeschgkbxlaksbu` and `zciukyvizcytlxoezjfq`
measurements remain historical and do not establish active-project results. See the latest
PHASE-3.5B.md owner-control evidence. Unchecked items remain unverified.
Local Docker tests do not establish Supabase compatibility.
Keep endpoint credentials outside Git and redact them from reports.

- [x] Apply all checked-in migrations with `bun run db:migrate` through
  `DATABASE_URL_DIRECT`, using the direct endpoint and migration-owner credentials from
  an environment with the required networking. Confirm the ledger/schema and that no
  pooled-URL fallback was used.
- [x] Set `TEST_DATABASE_URL` to the throwaway project's direct endpoint and run the full
  real-Postgres tier with `CI=true` (`bun run test:db`). Preserve the isolated schemas and
  restricted-runtime privilege assertions. **Role creation, membership and role switching
  in the test fixtures may need adjustment on hosted Postgres**: inspect provider permissions
  and, if necessary, pre-provision the restricted test role with an authorized owner. Record
  any fixture changes; do not replace restricted-role assertions with owner-only checks.
- [x] Use `DATABASE_URL` with the actual transaction pooler and restricted runtime role.
  Verify unprepared queries with the adapter's `prepare: false`, and contention/release of
  the schema-scoped transaction advisory lock through independent connections, including
  commit and rollback. Check session issuance/account revocation and that fresh validation
  does not wait on that lock. Do not substitute session-level locks or rely on session state.
  On kibwubxqbiciflunmfvd, all 11 checks passed in one newly authorized run on 2026-10-14,
  including transaction locks, session validation and committed revocation after reconnection.
  The complete process and cleanup exited 0 in 198.61 seconds. Earlier CONNECT_TIMEOUT and
  CONNECTION_CLOSED attempts remain historical evidence; laptop sleep is a possible,
  unconfirmed explanation. The native Node query/digest probe also passed.
- [x] Run `SHOW server_version;` through the direct endpoint and compare its major with the
  **Postgres 17 target** in Docker Compose and GitHub Actions. Record the actual version;
  if it differs, align the image pins with the project's major before deployment.
- [ ] Run `bun run maintenance budget` through the direct endpoint and compare its
  whole-database bytes and Dovetail table/index totals with the dashboard's database-size
  measurement. Record units, system/provider overhead and measurement timing. Reassess the
  400 MiB free soft budget from observed accounting; it is not a guaranteed app allowance.

Record the project version, dates and sanitized results in the Phase 3 Unverified list.
Only clear checks actually exercised; pricing, storage quotas and other Supabase assumptions
remain open until independently verified.

The quota-accounting item remains open: the original-project budget report measured 12,244,659 bytes
for the current database and 212,992 bytes for Dovetail tables/indexes. The dashboard value
provided was 0.03 GB disk used and 2 GB provisioned disk, which is a different metric. The
final 2.92% soft-cap utilization does not validate a billing quota or guarantee free capacity.

The preceding zciukyvizcytlxoezjfq project's final report measured **12,195,507 bytes** for the current database
and **212,992 bytes** for the seven app table/index relations (2.91% of the soft cap).
No replacement-project dashboard quota measurement has been supplied. The old disk values
above are historical and must not be applied to this new project. All isolated test schemas
were removed; the public migration ledger and restricted runtime role remain, without app data.
The user confirmed the replacement Data API is disabled; dashboard state was not independently
observed by the agent.

## Provider privilege defaults — migration 0004

Dovetail keeps its existing public-schema tables and schema-relative migrations. There is no
Drizzle schema-definition change, data relocation, runtime interface change or new dependency.
0004_provider_privilege_defaults.sql changes only the current creating owner's defaults:
PUBLIC and existing anon/authenticated/service_role lose schema-scoped table, sequence and
routine defaults. Missing provider roles are skipped, never created by production SQL.

The global default PUBLIC EXECUTE on routines is removed for that owner in every schema.
Postgres cannot remove this built-in global grant with an IN SCHEMA revoke. This affects
future functions/procedures created by that owner elsewhere; existing routines keep their
ACLs. Other global grants to these recipients (including inherited grants) cause an actionable
transactional failure; they are not silently revoked. No supabase_admin defaults are changed.
Defaults belong to the role actually creating the objects, not its inherited memberships.

The runner checks inventory ownership, repairs known object/column grants, then checks safe
creating-owner defaults and remaining/inherited inventory privileges before committing.
No-pending invocations still repair object grants, but do not silently repair drifted defaults.
To correct drift, review and run the approved 0004 policy block as the same owner; ownership
transfers or a new migration owner require explicit provisioning/review rather than an automatic
credential or ownership change. Failures roll back the migration, ledger, defaults and repair.
The seven application-table RLS settings/policies remain unchanged; the ledger retains its
existing owner-only privilege protection and its existing RLS state.

Provider service_role may bypass RLS, so RLS alone is insufficient. Functions are not governed
by table RLS. Keeping grants absent is required even while the unused Data API is disabled.
Explicit runtime permissions remain; trigger execution does not require a new runtime EXECUTE
grant on the already-created trigger functions. See
[Supabase API security](https://supabase.com/docs/guides/api/securing-your-api),
[custom schemas](https://supabase.com/docs/guides/api/using-custom-schemas),
[privilege troubleshooting](https://supabase.com/docs/guides/troubleshooting/custom-role-inherits-privileges-that-were-not-explicitly-granted-ddaa1c)
and [Postgres default privileges](https://www.postgresql.org/docs/17/sql-alterdefaultprivileges.html).

### Catalog regression and fixture isolation

The catalog check discovers every relation (ordinary, partitioned, foreign, view, materialized
view and sequence) and routine (including overloads/procedures), plus column ACLs. It expands
NULL ACLs, considers PUBLIC, grant options, inherited effective access, SET ROLE reachability and ownership, and does
not filter discovery by inventory names. Unsupported independently grantable types cause a
clear failure until the audit/default policy is extended. Indexes, constraints and triggers
have no separate access ACL; their owning relation/function is covered.

An independent completeness comparison catches unknown objects even when safe defaults kept
them private. The inventory bounds what the runner may repair; never add unrelated provider
objects simply to make an audit green. Shared embedded and real tests retain restricted-runtime,
IT, log immutability and unrelated-grant preservation assertions. The repeat-default baseline
is captured after 0004; a separate assertion verifies rollback to the initial defaults.

Real fixtures use a unique passwordless NOLOGIN migration owner for each isolated schema.
That owner has CREATEROLE only for test provisioning and never owns production objects.
The provisioning administrator receives fixture membership, and pg_stat_activity observation
uses the administrator separately. Runtime operations still SET LOCAL ROLE dovetail_runtime.
Teardown drops fixture-owned schema objects, reverses the fresh owner's sole global routine
change, and drops only roles created by the fixture. No cluster-wide DROP OWNED is used.
Hosted operators need role-creation/membership provisioning rights; keep that requirement
separate from restricted runtime credentials. PGlite databases are disposable per test.

### Hosted verification — operator-run only

The block below is the historical public-schema audit procedure; it is not the isolated
wireless fixture's schema-specific report. Current direct-profile evidence and its Data API
503 limitation are recorded in [hosted verification](OVERWATCH-HOSTED-VERIFICATION.md).
Use a throwaway project. Run as
the same creating role used for direct migrations (SQL Editor normally uses postgres).
Inspect current ACL/default/role inventories first; keep full results. Confirm Enable Data API
is off in Dashboard -> Data API integration. If the API is needed for unrelated objects,
review Exposed schemas instead; SQL alone does not prove the dashboard state.

After reviewing the owner-wide routine-default impact, apply the checked-in migrations via
the direct URL using private environment configuration. Never paste credentials into SQL,
chat or reports. Then run this read-only block. It scans all public objects intentionally:
non-Dovetail findings must be classified separately, not blindly revoked.

```sql
BEGIN READ ONLY;
SET LOCAL search_path TO public, pg_catalog;
SELECT current_user,session_user,current_setting('server_version') AS server_version;
SELECT rolname,rolsuper,rolbypassrls FROM pg_roles
WHERE rolname IN ('anon','authenticated','service_role','dovetail_runtime');
SELECT pg_get_userbyid(d.defaclrole) AS creator,COALESCE(n.nspname,'<global>') AS schema_name,
       d.defaclobjtype,d.defaclacl::text
FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
WHERE d.defaclnamespace=0 OR n.nspname='public';
-- Full object inventory: missing objects must not turn into a false empty pass.
SELECT c.oid,'relation'::text AS class,
  CASE WHEN c.relkind='S' THEN 'sequences' WHEN c.relkind IN ('v','m') THEN 'views' ELSE 'tables' END AS kind,
  c.relname::text AS name,format('%I.%I',n.nspname,c.relname) AS identity,c.relowner AS owner,
  COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END::"char",c.relowner)) AS acl
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','f','v','m','S')
  UNION ALL SELECT p.oid,'routine',CASE WHEN p.prokind='p' THEN 'procedures' ELSE 'functions' END,
  format('%I(%s)',p.proname,oidvectortypes(p.proargtypes)),
  format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),p.proowner,
  COALESCE(p.proacl,acldefault('f',p.proowner))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public';
-- Exposure report: expected zero findings on every Dovetail object/column.
WITH objects AS (SELECT c.oid,'relation'::text AS class,
  CASE WHEN c.relkind='S' THEN 'sequences' WHEN c.relkind IN ('v','m') THEN 'views' ELSE 'tables' END AS kind,
  c.relname::text AS name,format('%I.%I',n.nspname,c.relname) AS identity,c.relowner AS owner,
  COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END::"char",c.relowner)) AS acl
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','f','v','m','S')
  UNION ALL SELECT p.oid,'routine',CASE WHEN p.prokind='p' THEN 'procedures' ELSE 'functions' END,
  format('%I(%s)',p.proname,oidvectortypes(p.proargtypes)),
  format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),p.proowner,
  COALESCE(p.proacl,acldefault('f',p.proowner))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'),recipients AS (SELECT 0::oid AS oid, 'PUBLIC'::text AS role, false AS superuser
  UNION ALL SELECT oid,rolname::text,rolsuper FROM pg_roles
  WHERE rolname IN ('anon','authenticated','service_role')),
  grants AS (
    SELECT o.identity,NULL::text AS column_name,a.grantee,a.privilege_type,a.is_grantable
    FROM objects o CROSS JOIN LATERAL aclexplode(o.acl) a
    UNION ALL
    SELECT o.identity,att.attname::text,a.grantee,a.privilege_type,a.is_grantable
    FROM objects o JOIN pg_attribute att ON o.class='relation' AND att.attrelid=o.oid
    CROSS JOIN LATERAL aclexplode(att.attacl) a WHERE att.attnum>0 AND NOT att.attisdropped
  )
  SELECT g.identity,g.column_name,r.role,g.privilege_type,g.is_grantable,
  CASE WHEN g.grantee=0 THEN 'PUBLIC' WHEN g.grantee=r.oid THEN 'direct' WHEN r.oid=0 THEN 'PUBLIC' WHEN pg_has_role(r.oid,g.grantee,'USAGE') THEN 'inherited' ELSE 'SET ROLE' END AS source
  FROM grants g CROSS JOIN recipients r
  WHERE CASE WHEN g.grantee=0 THEN true WHEN r.oid=0 THEN false
    ELSE r.superuser OR pg_has_role(r.oid,g.grantee,'USAGE') OR pg_has_role(r.oid,g.grantee,'SET') END
  ORDER BY g.identity,g.column_name,r.role,g.privilege_type;
-- Creating-owner defaults: expected zero rows after approved hardening.
WITH recipients AS (SELECT 0::oid AS oid, 'PUBLIC'::text AS role, false AS superuser
  UNION ALL SELECT oid,rolname::text,rolsuper FROM pg_roles
  WHERE rolname IN ('anon','authenticated','service_role')),
  kinds(type,base_type) AS (VALUES ('r'::"char",'r'::"char"),('S'::"char",'s'::"char"),('f'::"char",'f'::"char")),
  defaults AS (
    SELECT k.type,'global' AS scope,COALESCE(d.defaclacl,acldefault(k.base_type,current_user::regrole::oid)) AS acl
    FROM kinds k LEFT JOIN pg_default_acl d ON d.defaclrole=current_user::regrole::oid AND d.defaclnamespace=0 AND d.defaclobjtype=k.type
    UNION ALL SELECT d.defaclobjtype,'schema',d.defaclacl FROM pg_default_acl d
    WHERE d.defaclrole=current_user::regrole::oid AND d.defaclnamespace=current_schema()::regnamespace AND d.defaclobjtype IN ('r','S','f')
  )
  SELECT d.type::text AS object_type,d.scope,r.role,a.privilege_type,a.is_grantable
  FROM defaults d CROSS JOIN LATERAL aclexplode(d.acl) a CROSS JOIN recipients r
  WHERE CASE WHEN a.grantee=0 THEN true WHEN r.oid=0 THEN false
    ELSE r.superuser OR pg_has_role(r.oid,a.grantee,'USAGE') OR pg_has_role(r.oid,a.grantee,'SET') END
  ORDER BY object_type,scope,r.role,a.privilege_type;
-- App RLS tables: seven before 0005, eight after 0005, nine after 0006.
SELECT relname,relrowsecurity FROM pg_class
WHERE relnamespace='public'::regnamespace
  AND relname IN ('accounts','posts','versions','modules','logs','uid_counter','sessions','storage_objects','rate_windows')
ORDER BY relname;
SELECT child.rolname AS member,parent.rolname AS granted_role,m.inherit_option,m.set_option
FROM pg_auth_members m JOIN pg_roles child ON child.oid=m.member
JOIN pg_roles parent ON parent.oid=m.roleid
WHERE child.rolname IN ('anon','authenticated','service_role');
ROLLBACK;
```

Expected current Dovetail inventory: accounts, posts, versions, modules, sessions, logs,
uid_counter, storage_objects (after 0005), rate_windows (after 0006), _dovetail_migrations; logs_id_seq, versions_id_seq; protect_it_account(),
reject_truncate(), reject_log_mutation(), protect_counter(). No application view exists yet.
Missing objects, unexpected owners, unsafe defaults or inherited provider access need review.
No result may be inferred from this plan or from local Docker/PGlite results.

With TEST_DATABASE_URL privately configured for the throwaway project's direct test owner,
run the real tier yourself with CI=true and the documented TEST_DATABASE_TIMEOUT_MS allowance.
Run the restricted-runtime pooled checks afterward to confirm continued operation. Record
project identity, exact revision, version, counts and duration, and reconfirm final region/Data
API settings. Keep these checks unverified until actually executed. Postgres 17 remains the
target; report a major-version mismatch before changing the pin.

Hosted execution update (2026-10-14): after user authorization, migration 0004 was applied
on replacement Sydney project zciukyvizcytlxoezjfq / PostgreSQL 17.11 through the direct TLS
endpoint. All 14 Dovetail objects and migration-owner defaults passed the forbidden-grant
checks, and all 11 restricted transaction-pooler checks passed. Data API disabling is
user-confirmed. The complete hosted real tier finished 21 passed / 1 failed / zero skips:
the inheritance fixture cannot modify Supabase's reserved anon role (42501). Two empty
NOLOGIN fixture roles remain because the owner also lacks DROP ROLE permission; provider
admin assistance is needed for their removal. This is not a green hosted regression result.
See PHASE-3.5B.md for the exact revision/fingerprint, timings, cleanup evidence and remaining
work. Existing provider rls_auto_enable()/ensure_rls automation was preserved separately
from the Dovetail inventory. The production migration is now applied and must not be edited.

### Privileged cleanup request for historical test roles

Request for Supabase support / a provider administrator (the user submits it):

> Project zciukyvizcytlxoezjfq, PostgreSQL 17.11: two empty NOLOGIN roles were left by a
> failed privilege-test fixture. The postgres owner cannot remove them (42501: permission
> denied to drop role). Please inspect and remove only the two roles below, or provide
> appropriately scoped cleanup assistance. Previous inspection found no memberships or
> object dependencies. Do not reset the project, change provider roles, reassign objects
> or run DROP OWNED. No connection credentials are included in this request.

Run the read-only inspection first. If anything has changed, stop and investigate:

```sql
BEGIN READ ONLY;
SELECT oid,rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,
       rolreplication,rolbypassrls
FROM pg_roles
WHERE rolname IN (
 'dovetail_parent_c20efad9f68748438367349ae388d72e',
 'dovetail_parent_15e6a699d78549fb83260083c58b4714'
);
SELECT r.rolname,d.dbid,d.classid::regclass,d.objid,d.deptype
FROM pg_shdepend d JOIN pg_roles r ON r.oid=d.refobjid
WHERE d.refclassid='pg_authid'::regclass AND r.rolname IN (
 'dovetail_parent_c20efad9f68748438367349ae388d72e',
 'dovetail_parent_15e6a699d78549fb83260083c58b4714'
);
SELECT p.rolname AS parent,c.rolname AS member,g.rolname AS grantor,
       m.admin_option,m.inherit_option,m.set_option
FROM pg_auth_members m JOIN pg_roles p ON p.oid=m.roleid
JOIN pg_roles c ON c.oid=m.member JOIN pg_roles g ON g.oid=m.grantor
WHERE p.rolname IN (
 'dovetail_parent_c20efad9f68748438367349ae388d72e',
 'dovetail_parent_15e6a699d78549fb83260083c58b4714'
) OR c.rolname IN (
 'dovetail_parent_c20efad9f68748438367349ae388d72e',
 'dovetail_parent_15e6a699d78549fb83260083c58b4714'
) OR g.rolname IN (
 'dovetail_parent_c20efad9f68748438367349ae388d72e',
 'dovetail_parent_15e6a699d78549fb83260083c58b4714'
);
ROLLBACK;
```

Only a sufficiently privileged operator should execute this guarded removal. It refuses
privileged roles, memberships or object dependencies, and rolls both removals back if one
fails. An absent role is left alone:

```sql
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '5s';
DO $$
DECLARE role_name text; target record;
BEGIN
 FOREACH role_name IN ARRAY ARRAY[
  'dovetail_parent_c20efad9f68748438367349ae388d72e',
  'dovetail_parent_15e6a699d78549fb83260083c58b4714'
 ] LOOP
  SELECT * INTO target FROM pg_roles WHERE rolname=role_name;
  IF NOT FOUND THEN CONTINUE; END IF;
  IF target.rolcanlogin OR target.rolsuper OR target.rolcreatedb
     OR target.rolcreaterole OR target.rolreplication OR target.rolbypassrls
     OR EXISTS (SELECT 1 FROM pg_shdepend
                WHERE refclassid='pg_authid'::regclass AND refobjid=target.oid)
     OR EXISTS (SELECT 1 FROM pg_auth_members
                WHERE target.oid IN (roleid,member,grantor)) THEN
   RAISE EXCEPTION 'Historical fixture role needs review: %',role_name;
  END IF;
  EXECUTE format('DROP ROLE %I',role_name);
 END LOOP;
END $$;
COMMIT;
```

Repeat the first SELECT afterward and require zero rows before marking historical cleanup
complete. The project owner was already denied removal; the SQL Editor using that same
owner is not a privilege workaround. No support request is sent automatically by Dovetail.

Historical hosted verification before user-retirement (2026-10-14): the repaired fixture snapshot completed one
all-green real-Postgres run on zciukyvizcytlxoezjfq / PostgreSQL 17.11: **23 passed, zero
failures/skips, 2,648.71 seconds**. All 11 restricted transaction-pooler checks and the Node
22.20.0 pooled-query/digest smoke check passed. Final catalog inspection found zero forbidden
grants on all 14 Dovetail objects, private creator defaults, unchanged provider memberships,
unchanged RLS/data, five ledger entries, zero fixture schemas and zero newly leaked roles.
At that time the two historical empty parent roles still required the request/SQL above;
the user subsequently retired that project, so no cleanup against it is now planned. Provider automation was preserved. Data API disabling remains user-confirmed.

The applied 0004 bytes and production source were unchanged during fixture repair. Source
snapshot SHA-256: 01da2232f675660118175979e760acde923330017a277c036d43845661327153, based on
807612fca04b624718b8ff71421de533527097f8 plus uncommitted changes. See PHASE-3.5B.md for
local counts, evidence, review files and proposed commits. The preceding failed hosted result
is historical, not the current regression status. Actions for this revision, historical-role
removal, quota accounting, production-region/performance and recovery remain unverified.
Fresh SQL budget: 12,170,931 database bytes, 2.90% of the 400 MiB soft cap; no prune candidates.

## Developer authority and owner tools

Control is **developer/owner through code and SQL > IT dashboard with full administrative data
control > configured admins > increasingly restricted roles**. IT is an application identity;
the runtime database login is separate. Host-only IT reset, rotation and same-UID handover
are implemented in the [IT operations runbook](IT-OPERATIONS.md). Owner tools below manage
database privileges and registered fixture recovery; they do not replace IT recovery.

Dovetail guards protect ordinary operations. The object owner can deliberately change them
through SQL and new migrations. Supabase retains platform superuser authority, so Dovetail
must preserve your administration of every object/role it creates within that hosting boundary.
The former orphan roles were a fixture lifecycle mistake, not an intended framework restriction.

Use separate direct owner credentials with the host-only command:

```sh
bun run db:admin check
bun run db:admin probe
# Supply DATABASE_RUNTIME_PASSWORD privately in the environment, never as an argument.
bun run db:admin provision-runtime
bun run db:admin cleanup-fixtures --receipt=.local/database-recovery/RECEIPT.json
bun run db:admin cleanup-fixtures --receipt=.local/database-recovery/RECEIPT.json --apply
```

check is read-only and reports identity, Dovetail ownership, provider/default exposure, guard
state, runtime privileges and owner administration of the runtime role. An empty installation
is reported as an empty object inventory; it is not proof of a secure populated installation.
probe explicitly creates and removes isolated objects, edits a column and proves a child role
can be removed after its temporary creator disappears. Run it before applying migrations.
All commands require DATABASE_URL_DIRECT; they never fall back to a pooled runtime URL.

provision-runtime creates a new dovetail_runtime login with the existing restricted grants,
checks ADMIN/SET authority before commit and refuses to alter an existing role. Use a randomly
generated password of 24-256 printable ASCII characters without spaces. A SCRAM verifier is
computed with Node's standard crypto library before role DDL so server statement logging cannot
record the plaintext password. The verifier is sensitive too; neither it nor the password is
printed, placed in arguments, committed or written into recovery receipts. Application passwords
continue to use the unchanged Argon2 wrapper. Configure the new restricted pooler URL privately.

For Neon, use `provision-neon-runtime` on a new installation. Neon requires a plaintext
initial password at role creation. This command generates a one-time value inside Postgres
and applies the same grants and authority checks. Use Neon's password reset to issue the
serving credential before connecting the app. [Feeding app setup](FEEDING-PROGRAM.md#neon-and-vercel).

Every created fixture role receives persistent administrator control in its creation transaction:
CREATEROLE, ADMIN TRUE, SET TRUE, INHERIT FALSE. Effective grants are checked across provider
membership rows, preserving provider-issued ADMIN authority. Both runtime and privilege fixture
creation use this lifecycle. Temporary creators are removed only after their dependents.
Provider roles that already exist are never adopted for cleanup or assigned new credentials.

Fixtures and probes write credential-free, versioned receipts into ignored
.local/database-recovery before provisioning commits. They record endpoint identity without
credentials, database/administrator OIDs, role/schema names and OIDs, and pending/complete state.
A rolled-back receipt can reference absent objects; recovery reports those as already absent.
Normal teardown uses the same guarded recovery path, without DROP OWNED or dependency cascades.

Recovery previews by default. Apply verifies the database/endpoint, administrator and object OIDs,
owner control and external dependencies, then removes only registered fixture objects with
RESTRICT inside one transaction. Existing data, replaced identities or unrelated dependencies
cause refusal, not automatic cleanup. Lock timeout is 250 ms and statement timeout is one second
per statement. Dependent view/routine arrangements or new object kinds can require reviewed
manual SQL; a failure rolls the entire cleanup back. Backup receipts before moving your checkout.

If a process crashes, rerun check, inspect the pending receipt, preview its cleanup, then apply.
If administration is missing, do not remove the remaining administrator or try to grant yourself
authority you lack. Use the surviving authorized administrator, or provider support for an
already orphaned role. Historical orphan roles cannot be repaired by merely replaying migrations or resetting
application tables. The user retired the affected old project; do not target its endpoints.

### Deliberate owner maintenance

Owner-issued SQL still invokes ordinary triggers. A permission error, a Dovetail trigger error,
and a foreign-key/check constraint error have different remedies. The owner can change columns,
functions and protections, but schema changes belong in a new migration with corresponding
schema definitions and privilege inventory updates. Earlier migration history stays immutable.
A fork may intentionally replace these defaults; runtime grants must remain deliberately scoped.

For an explicit log deletion, review/export the exact records first and use a bounded transaction:

```sql
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1s';
ALTER TABLE public.logs DISABLE TRIGGER logs_append_only;
-- Replace the reviewed example ID; do not use an unrestricted predicate.
WITH removed AS (DELETE FROM public.logs WHERE id = 123 RETURNING id)
INSERT INTO public.logs(action,outcome,event_class,event_kind)
SELECT 'owner-reviewed-log-removal:count=' || count(*)::text,
       'success','mandatory','maintenance' FROM removed;
ALTER TABLE public.logs ENABLE TRIGGER logs_append_only;
COMMIT;
```

For normal retention, prefer the existing preview-first maintenance command, which refuses
mandatory rows. The raw owner procedure is an exceptional override, not automatic mandatory
retention. Exports and historical evidence remain the operator's responsibility. If any step
fails, ROLLBACK; row changes and trigger state roll back together. The host credential never
belongs in a browser or general-purpose web SQL endpoint.

For IT credentials/username changes, use the [generation-aware owner commands or guarded SQL
repair](IT-OPERATIONS.md#deliberate-owner-sql-inspection-and-repair), preserving UID/provenance,
session revocation and mandatory audits. Replacing an IT record requires deliberately resolving dependent records, then temporarily
disabling only accounts_protect_it inside a transaction and restoring it before commit. Existing
check constraints still apply. Counter repair similarly requires disabling only
uid_counter_monotonic, preserving nonnegative values and choosing a value at least as high as
all previously committed allocations; lowering/recycling identifiers can create collisions.
Do not use session_replication_role, disable all triggers, or leave a guard disabled between
transactions. Document the repair and append a maintenance event. Bootstrap only creates the
first IT seat in an empty database. Recovery is host-only; no web recovery route exists.

For database ownership handover, inventory Dovetail objects and verify the new owner's capability first.
Transfer only those objects, establish that creator's private defaults, and validate migration
access before withdrawing the old owner's access. Do not automatically reassign provider
objects or defaults. A different migration owner has different defaults and must be provisioned
explicitly.

### Clean replacement project runbook

Keep the old project and its evidence until the replacement passes. Create a clean Sydney
verification project, disable its Data API, copy the direct and pooler endpoints from Connect,
and configure private local credentials. No old runtime password or app records are copied.
Confirm TLS, project identity and Postgres major 17; report a mismatch before changing image pins.
Run the owner probe first, then db:migrate, provision-runtime and check. Run the complete real
suite once with CI=true and TEST_DATABASE_TIMEOUT_MS=600000; targeted passes do not substitute
for this acceptance run. Verify restricted pooler queries/locks/session revocation, private
provider grants, intact RLS/guards, persistent owner control and zero unexpected fixture objects.
Compare the new project's budget separately. Record actual counts, version, revision and duration.
Production region, hosting performance, quota accounting and dashboard features remain separate.
A normal remote database reset preserves custom roles; removing old orphan roles needs provider
assistance or retiring the old project after explicit confirmation.

### Explicit runtime password rotation

Refusing an existing role in provision-runtime prevents accidental credential replacement; it
does not remove owner SQL authority. For a deliberate rotation, connect as the owner with psql
using its interactive password prompt (host/port/user/database arguments contain no secrets),
then run the psql command \password dovetail_runtime and enter the new password privately.
Update the ignored runtime URL/hosting secret and recycle application connections. Do not put
the plaintext password in chat, command arguments or SQL scripts. The owner retains ADMIN/SET
authority after rotation; run db:admin check to confirm.


### Active replacement verification — 2026-10-14

kibwubxqbiciflunmfvd / Postgres 17.11 passed the full direct real tier: **26 passed, zero
failures/skips, 3,153.58 seconds** on code fingerprint
08e88850b6dc9d4004788dbc6279abcd7da7c7081441b255cde8f54ab2ea3236.
Owner DDL/role cleanup was proven using non-superuser administration, including deleting a
child after its temporary creator was removed. The new runtime secret is private and separate
from the migration/test owner. Data API disabling is user-confirmed.

At the preceding checkpoint, pooler acceptance was incomplete: the initial run passed 4 checks before CONNECT_TIMEOUT; the
one explicitly authorized sequential rerun passed 2 before CONNECTION_CLOSED during concurrent
parameterized queries. Later lock/session/revocation checks were not reached. Direct cleanup
also suffered connection/DNS failures, then succeeded through its name/OID-checked receipt
once connectivity returned. The final read-only audit found zero fixture roles/schemas, all
14 objects owner-controlled, no Dovetail provider/default exposure, RLS/guards intact, five
ledger entries, zero app records and all UID counters zero. The restricted runtime's owner
administration remains ADMIN/SET with INHERIT FALSE. No additional pooler retry had been
attempted at that checkpoint; the subsequent user-authorized acceptance is recorded below.

The budget report measured **12,277,427 database bytes**, **212,992 Dovetail table/index bytes**,
**2.93%** of the 400 MiB soft cap and zero prune candidates. Dashboard quota accounting,
production performance/region, export/recovery deployment and Actions for this uncommitted
revision remain unverified. See PHASE-3.5B.md for the complete local/hosted counts and failures.


### Complete pooler acceptance — 2026-10-14

After explicit user authorization, the unchanged 11-check transaction-pooler contract passed
**11/11, zero failures/skips**, on kibwubxqbiciflunmfvd / Postgres 17.11. Checks took 179.82
seconds; the complete process including successful cleanup exited 0 in 198.61 seconds.
Unprepared concurrent queries, restricted privileges, account/session operations, digest-only
storage, silent invalid credentials, advisory-lock contention/release and validation independence,
rollback, guest-capacity fallback and revocation after reconnection were all exercised.

The final read-only audit found zero fixture roles/schemas, all 14 objects owner-controlled,
zero forbidden Dovetail provider/default grants, intact guards/RLS and owner administration,
five ledger entries, no application records and zero UID counters. No application source or
production timeouts changed. Earlier failures are preserved; the reported laptop sleep is
plausible but unconfirmed as their cause.

The latest SQL budget is 12,203,699 database bytes and 212,992 Dovetail table/index bytes,
2.91% of the 400 MiB soft budget, with no prune candidates. Dashboard quota comparison,
production region/performance, export/recovery deployment and Actions for this uncommitted
revision remain open. Data API disabling remains user-confirmed. See PHASE-3.5B.md for the
source fingerprint, all 11 assertions and preserved evidence.


### Publication verification — 2026-10-14

The database/owner source revision c7ed140d29f41eb0d8769521abdce716ad6c2de9 passed
[PR Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38567602365) and
[push Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38567553519): 115 unit,
15 embedded and 26 real-Postgres cases, with zero failures/skips. Strict typing, required
Node 22.20.0 password/Web Crypto compatibility and native imports passed. These are actual
Linux CI results, separate from the 26-case hosted direct run and 11-check hosted pooler run.
See PHASE-3.5B.md for fingerprints and remaining deployment/quota/recovery checks.

## Phase 4: private storage and migration 0005

`0005_phase4_posts_modules_storage.sql` adds post revisions, explicit version storage references and `storage_objects`. It preserves existing payloads and records legacy file keys as `unreconciled` with unknown charges. Eight application tables have RLS; the complete grant inventory is now nine tables including the ledger, two sequences and four trigger functions: **15 independently grantable objects**. Earlier SQL and snapshots remain unchanged. Inventory repair and independent provider/PUBLIC catalog regression checks include the new table; no provider-managed Storage table is modified.

Run migrations using the owner direct URL, then:

```sh
bun run db:admin grant-runtime
bun run db:admin check
```

`grant-runtime` requires an existing safe `dovetail_runtime`, retained owner ADMIN/SET authority, appropriate object ownership and no elevated/forbidden inherited privileges. It only grants the reviewed inventory, including the lifecycle table. It is idempotent and does not change passwords, role attributes or owner administration. Code/owner SQL remains above runtime policy; no rule prevents a deliberate owner migration.

For Supabase Storage configure a private bucket with an explicit finite `file_size_limit`. Keep that ceiling stable while upload tokens are outstanding: increasing it early could let an old token upload more than its reservation. Use the **project Secret API key** from Settings → API Keys (`sb_secret_...`) as `SUPABASE_STORAGE_SECRET_KEY`; this is **not** the S3 access-key/secret pair under Storage → S3. `SUPABASE_URL` identifies the project and `SUPABASE_STORAGE_BUCKET` the bucket. The server sends the key in `apikey`; signed client uploads/downloads receive only short-lived capabilities. Dovetail never restores provider-role grants on application tables. Disabling Data API does not disable Storage's separate API.

The reservation lock is specific to storage and transaction-scoped. Each pending intent reserves **two bucket ceilings** for staging and final publication, even when the claimed file is small. Verification replaces the final reservation with actual bytes; staging retains its ceiling charge until its capability expires and deletion succeeds. References from posts/versions share one final-key charge. Free defaults remain 10 MiB per file/400 MiB storage; the bucket ceiling can make admission deliberately more conservative. Quota exhaustion blocks new reservations, not reads, text mutations or restoration of already-retained files.

Supabase signed upload tokens last two hours; Dovetail waits an additional minute. A successful upload does not justify deleting staging early: a still-live token can recreate that key. Abandoned cleanup requires both the configured age (24 hours) and capability expiry. Final publication is create-only, uses verified MIME metadata and conservative cache control. Downloads require fresh authorization and expire within 60 seconds, but already issued URLs/provider caches cannot promise immediate revocation.

Storage network operations stay outside SQL locks. Completion/deletion leases use fencing tokens. Interrupted copy, ambiguous responses and failed deletion leave charged lifecycle state; cleanup retries only known generated/reviewed keys and frees charges after confirmed deletion. Use adapters whose operations finish within the five-minute lease; the supplied Supabase adapter has 30-second per-request bounds. There is no distributed transaction with Storage: after a host crash or provider uncertainty, review lifecycle errors and actual remote objects. Never treat a timeout as proof that a file does not exist.

Host commands (no scheduler or public endpoint):

Storage maintenance uses `DATABASE_URL_DIRECT` and the selected `DOVETAIL_DATABASE_SCHEMA`
(default `public`). Schema names must start with a lowercase letter and contain only
lowercase letters, digits or underscores; invalid values are rejected before connecting.

```sh
bun run storage:maintenance report
bun run storage:maintenance cleanup
bun run storage:maintenance cleanup --apply
# Only after personally inspecting the physical legacy object:
bun run storage:maintenance reconcile LEGACY_ID ACTUAL_BYTES MIME SHA256 --apply
```

Reconciliation is an explicit owner attestation, records mandatory maintenance and does not rename files or assume unknown size zero. Inspect both current and historical keys. Unsupported unsafe legacy key formats need a reviewed owner migration; generated new keys use only `staging/UUID` and `files/UUID`. Use a private absolute disk root outside served assets; no other process should replace its directories/symlinks while the adapter is running.

### Hosted Storage verification

Use a throwaway project, privately configure the direct owner, restricted pooled runtime and project API secret. Set `SUPABASE_TEST_PROJECT_REF` explicitly to that project's reference, then run `bun run verify:storage`. It creates an isolated schema and a uniquely named private bucket. It never applies 0005 to the hosted application's `public` schema. Fixture ownership uses existing recovery receipts; bucket recovery receipts under ignored `.local/storage-recovery/` contain project/bucket identity, creation timestamp and registered keys, never credentials or signed URLs.

The contract covers private bucket enforcement, all 15 object privileges/eight application RLS tables, unprepared restricted pooler operations, uploads/type/quota rejection, verified immutable publication, fresh authorized downloads, history, reviewed purge and physical cleanup/accounting. Fixture timestamps are explicitly advanced to test expiry cleanup without a two-hour delay; deleting the entire uniquely named bucket invalidates the remaining test upload namespace. Never reuse that bucket name. This adjustment is test-only; production cleanup waits for real capability expiry.

Guarded cleanup checks project/bucket creation identity and refuses unregistered objects. Do not run broad bucket-empty or SQL resets if cleanup fails. Inspect the receipt and remove only registered objects after confirming identity; preserve the original failure. Actual Phase 4 hosted results are recorded separately in `PHASE-4.md`. Data API disabling remains user-confirmed; deployment/recovery/load/cache behavior still requires production verification.

References checked during Phase 4: [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys), [signed upload lifetime](https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl), [Storage copy](https://supabase.com/docs/reference/javascript/storage-from-copy). Copy metadata/cache controls are supported by the [provider route](https://github.com/supabase/storage/blob/master/src/http/routes/object/copyObject.ts).

Signed-download caching has a separate provider path: its renderer emits `Expires` from the signed token instead of forwarding the final object's cache-control header. Acceptance checks no-store metadata through object-info and the signed response's bounded Expires header separately. Do not infer no-store browser behavior merely from object metadata. See the [provider renderer](https://github.com/supabase/storage/blob/master/src/storage/renderer/renderer.ts) and [signed-object route](https://github.com/supabase/storage/blob/master/src/http/routes/object/getSignedObject.ts).

Upload expiry is taken from the signed token returned by the authenticated Storage API, then persisted before the capability is returned to a client. The lifecycle deadline is the later of the initial reservation deadline and provider expiry plus one minute. It does not subtract a locally estimated two hours after minting. Hosted checks discovered about 70 seconds of workstation clock skew; signed-download lifetime is therefore measured against the provider response Date, not the workstation clock. Operators should still synchronize host clocks for sessions and reviewed preview expiry. No system clock settings were changed by this work.


## Phase 5 authentication, rate windows and host setup

0006_phase5_auth_rate_limits.sql adds accounts.last_totp_step and private rate_windows,
including its unique key/window and expiry indexes. Current installation has nine application
RLS tables, ten tables including the owner-only migration ledger, two sequences and four trigger
functions: **16 independently grantable objects**. Earlier SQL/snapshots remain immutable.
Provider/PUBLIC defaults, inventory repair, column grants and independent catalog checks also
cover rate_windows. No provider-managed table or Data API setting is changed.

The runtime needs SELECT/INSERT/UPDATE/DELETE on rate_windows. After applying migrations
through DATABASE_URL_DIRECT, run bun run db:admin grant-runtime for an existing safe runtime,
or provision-runtime for a new one. The reviewed grant command preserves its password,
flags and the administrator's ADMIN/SET authority. There is no CREATE/TRUNCATE/ledger grant.
The application uses DATABASE_URL only; startup never substitutes privileged credentials.

Runtime pools default to one connection per instance. DATABASE_POOL_SIZE configures the native
host; measure total connections before raising it on long-running hosts. prepare:false and
transaction-local schema selection remain mandatory. Normal validation still uses a fresh
joined statement; touches alone lock rows and recheck current validity. Login/issuance and
account-wide revocation share the existing account advisory lock. Password work is outside
that lock; final login checks the verified hash snapshot again after acquiring it.

Each applicable limiter key/window uses one upsert; key_hash is a domain-separated HMAC,
not a raw IP or username. Expired rows remain until bounded opportunistic or explicit cleanup.
A denial does not create a new row per request. Database errors fail admission closed. Defaults
are documented in [architecture](ARCHITECTURE.md#runtime-defaults-and-limits) and config;
host firewalls remain the first line of defense.

~~~sh
bun run maintenance rates                 # preview expired windows, default batch 100
bun run maintenance rates --apply --actor=owner-operation-id
~~~

Maximum batch is 1,000. Host cleanup records mandatory maintenance when it removes rows.
Opportunistic cleanup removes at most 50 and writes no cleanup audit per request.

### Minimal initial IT creation and manual enrollment

First complete owner diagnostics, migrations, reviewed runtime grants and module synchronization.
Privately configure independent SESSION_SECRET/IT_LOGIN_SECRET, a base32 IT_TOTP_SECRET and
non-obvious IT_LOGIN_PATH, then IT_BOOTSTRAP_USERNAME/IT_BOOTSTRAP_PASSWORD. Run bun run bootstrap
for preview and bun run bootstrap --apply to create the initial seat. The command requires the
current migration ledger and empty account table, rechecks emptiness under the account advisory
lock, and atomically commits the UID/account/mandatory audit. It never resets counters or overwrites
an existing seat. Clear bootstrap credentials from the private environment after use.

Manually enroll the private seed in an authenticator with SHA-1, six digits and 30-second steps.
Keep an owner-controlled offline recovery copy. No endpoint returns the seed or a QR code.
TOTP is checked against database time with \u00B11 step; last_totp_step rejects the same or older
accepted step atomically. A bad normal-login IT probe never changes IT lockout counters.

### IT recovery and handover

Use the existing preview-first [reset, rotation and handover commands](IT-OPERATIONS.md#preview-and-apply).
They guard the reviewed IT UID and credential generation, use the account-mutation lock and
commit credential changes, session revocation and mandatory audit together. For exceptional
manual repair, follow the [guarded owner SQL procedure](IT-OPERATIONS.md#deliberate-owner-sql-inspection-and-repair).
Rotation/handover also require [manual activation on every deployment](IT-OPERATIONS.md#coordinated-generation-cutover).
Backup restoration remains a separate operator check in [migrations](MIGRATIONS.md).

### Isolated Phase 5 hosted acceptance

bun run verify:phase5 requires an explicitly approved throwaway project reference and private
existing direct/runtime/Storage configuration. It extends the full Storage contract with HTTP
normal/IT login, DB-clock replay protection, guest fallback, CSRF/origin, coarse limits/rollback,
revision/history/visibility, signed publication/download, exact cleanup and committed revocation.
It creates a unique private bucket and isolated schema with controlled creator-role receipts.
Runtime operations use the actual restricted transaction-pooler login; owner access is setup and
cleanup only. It never applies 0005/0006 to hosted public, bootstraps its IT seat or changes existing
credentials/Data API. Public table counts, ledger hashes, RLS and fixture identities are compared
before/after. Data API disabled remains user-confirmed. See PHASE-5.md for actual results.

The earlier Phase 4 hosted run is historical evidence for its 15 objects/eight RLS tables.
Current acceptance expects 16 objects/nine RLS tables in its isolated schema. Fixture timestamps
may advance only to exercise expiry cleanup before deleting the entire unique bucket, invalidating
its test capabilities. Production cleanup waits for actual capability expiry. Recovery receipts
and sanitized reports live under ignored .local; logs never include keys, tokens or passwords.

## Phase 6 credential generation

Migration 0007 adds private accounts.it_credential_generation (positive safe bigint, default 1) and
it_credential_binding (nullable 64-hex digest). Legacy generation-one seats remain compatible; new
bootstrap/demo seats bind immediately. No new table/provider privilege or provider-owned storage change.
Owner recovery checks current ledger/object ownership and exactly one IT seat under the account lock;
account mutation, session revocation and mandatory audit commit together. Read the coordinated cutover
and deliberate owner SQL repair in [IT operations](IT-OPERATIONS.md) before rotating factors.
Runtime never receives owner credentials. The disposable preview evidence below does not migrate
hosted public or establish production readiness. Backups/rollback are documented in [migrations](MIGRATIONS.md).

### Durable disposable preview resources

The host-only `preview:acceptance` runner provisions a separate schema and uniquely named runtime/migration-owner roles, retaining administrator ADMIN/SET authority and recording OIDs before commit. It applies unchanged migrations only in that schema and rebinds fixture RLS policies to the unique runtime. Existing `public` data, owner defaults, runtime passwords and provider roles are preserved. See [isolated preview acceptance](PREVIEW-ACCEPTANCE.md) for preparation, private configuration and preview/apply cleanup.

### Corrected Vercel acceptance — 2026-10-15

Historical checkpoint: subsequent rotation, handover and physical cleanup completed; see the
[current verified outcome](PREVIEW-ACCEPTANCE.md#current-verified-outcome) and final checkpoint below.

The disposable Bun and Node deployments both exercised the existing restricted pooled runtime
against the registered preview schema. Fifty fresh grouped checks passed, with zero failures;
one Bun TOTP replay result was retained from the interrupted earlier sequence. Six isolated
Chromium contexts passed. Node authentication exercised its packaged native Argon2 backend.
Owner IT reset/revocation passed without changing UID, counters, generation or MFA replay state.

Public schema/data/policies and administrator defaults still match their original fingerprint.
The fixture retains 16 inventoried objects, nine RLS application tables, no forbidden provider
object grants and directly administrable roles. Four disposable accounts remain, with zero test
posts/versions. Three registered file intents remain charged and queued until actual signed-upload
expiry; no early deletion or accounting release was performed. Coordinated deployed IT rotation/
handover and physical cleanup remain open. These are actual deployed results, separate from local
suites and Actions. See [preview acceptance](PREVIEW-ACCEPTANCE.md#corrected-deployed-acceptance--2026-10-15)
for deployment identities, counts, evidence, remaining checks and guarded cleanup.

### Registered rehearsal cutover checkpoint

Historical checkpoint, before both generations were fully verified and the files deleted.

The disposable generation-1→2 IT secret rotation committed with mandatory audit 96. Nine live
pre-redeployment checks passed, including session revocation, stale-instance denial without lockout
increments, ordinary access and preservation of the IT UID/provenance/counters plus a text/history
marker. The current private fixture record tracks the confirmed generation; provider activation is
tracked separately. No public migration, new role, password reset or MFA replacement occurred.
The three upload-cleanup targets remain charged until their actual capabilities expire.
See PREVIEW-ACCEPTANCE.md for the manual provider checkpoint and remaining generation-2/3 checks.

### Completed disposable preview acceptance — 2026-10-15

The protected Bun and Node previews verified generation 1→2 secret rotation and generation 2→3
same-UID handover, with 22 successful rehearsal groups and one retained historical baseline failure.
All three registered file intents were deleted after real expiry: zero charged bytes and all six
physical keys independently absent. The final marker was purged only after both targets passed.
Four accounts, exactly one IT, 122 mandatory audits, nine application RLS tables and the registered
schema/roles/private bucket remain for review; posts and versions are zero. Hosted public and owner
administration remain unchanged. See the [final retained-fixture confirmation](PREVIEW-ACCEPTANCE.md#final-retained-fixture-confirmation).
Production rollout, backup restoration, quota accounting and load/cost/performance remain unverified.
