# Migration and backup runbook

Dovetail supports ordinary PostgreSQL and Supabase via postgres.js/Drizzle, embedded migration tests
and isolated real-Postgres contracts. Runtime queries use restricted transaction pooling with prepared
statements disabled. Migrations and owner tools require DATABASE_URL_DIRECT; there is no runtime URL
fallback. No build/start/request path applies migrations, synchronizes modules or creates accounts.

## Before a change

1. Identify project/database/schema/version as owner; compare with the Postgres 17 verification target.
   Review DATABASE.md owner-control, provider-default privileges, catalog inventory and guarded receipts.
2. Back up the database using provider-supported backups or pg_dump through the direct endpoint.
   Use an appropriate supported client, a private pgpass/service file or process environment; never
   put passwords in arguments/output. Include schema, data, migration ledger, ownership/grants and
   required role configuration. Store dumps encrypted outside the repository.
3. Back up private Storage files separately and reconcile their lifecycle references with the database.
   A SQL dump does not back up Supabase Storage object bytes. Provider-managed schemas are not Dovetail's
   migration target. Document endpoint/version/backup time and verify restoration in an isolated project.
4. Review SQL, snapshot and appended journal entry; earlier applied hashes must remain unchanged.
   Run strict types, all required CI tiers and acceptance first. Estimate DDL locks/table scans and plan
   a maintenance window on large tables. Function/request timeouts do not manage migration downtime.

## Apply and verify

Migration 0014 adds `sessions.maximum_idle_ms`. Apply it before starting this revision.
Session touches retain the longest observed idle gap, so ordinary session renewal cannot
revive access to a module whose shorter idle limit has elapsed. A new sign-in starts a new
idle history; other modules and global session deadlines retain their existing behavior.
The upgrade initializes existing histories to zero; earlier gaps cannot be reconstructed.
Installation-specific migration, administration and maintenance commands now honor
`DOVETAIL_DATABASE_SCHEMA` (default `public`), consistently with serving and storage tools.

Migrations 0009–0012 create the singleton Overwatch policy, session/file authority bindings
and runtime-duty SQL isolation. Upgraded native/Vercel servers require current migrations,
reviewed policy SELECT and runtime-duty EXECUTE grants before startup. Legacy IT sessions
are revoked; ordinary sessions preserve deadlines. Run the
migration/grant sequence below before activating the new server version. Identity is
initialized once; migration replay never recreates a missing policy record. See
[Overwatch deployment support](OVERWATCH-DEPLOYMENT.md) for target pinning, owner mode
cutovers and the remaining hosted headless/wireless activation gates.

Migration 0013 adds gateway_profile. Existing wireless policy stays Cloudflare-protected,
advances its epoch and revokes IT sessions; ordinary sessions keep their deadlines. Head
deployments must explicitly set DOVETAIL_OVERWATCH_GATEWAY to match owner policy. New direct
wireless requires an owner preview/apply with `--gateway=direct`; missing gateway configuration
cannot downgrade Cloudflare. Profile replacement requires a new head role and audience.
Migration 0012→0013 upgrade semantics passed embedded and real-Postgres regressions.
A fresh disposable hosted schema was migrated through 0013 for the
[direct wireless acceptance pair](OVERWATCH-HOSTED-VERIFICATION.md). The original hosted
application was unchanged; an existing hosted wireless upgrade remains unverified.

Use the existing direct owner configuration privately:

```sh
bun run db:admin check
bun run db:migrate
bun run db:admin grant-runtime
bun run modules:sync
bun run db:admin check
```

New empty installations may need the reviewed provision-runtime command first; grant-runtime repairs
an existing safe role without changing credentials/attributes/owner administration. Module sync is an
explicit separate operation. Never bootstrap over existing accounts. All schema/ledger writes and
inventory hardening in one migration invocation are transactional; failures roll back that invocation.
A no-pending invocation still checks ledger/default policy and repairs known-object grants. New objects
must extend the inventory/catalog contracts and RLS, with providers absent/present both supported.

Phase 6 adds 0007 generation/binding columns and checks on accounts; existing rows remain generation
one/unbound for compatibility until reviewed rotation. It creates no new table or provider grant.
The optional binding is private in responses. Check row counts, IT identity, current schema/ledger,
RLS/defaults/catalog exposure and restricted runtime operation after applying. This phase itself did
not apply 0007 to hosted public or contact Supabase.

## Rollback and recovery

There is no automatic down-migration or portable export/import/verify toolkit. Prefer a reviewed
forward migration; never edit applied SQL/snapshots or delete ledger rows to fake a rollback. A failed
migration transaction rolls back, but a successful later restore is a separate owner operation.
Coordinate code compatibility, writes since backup, immutable files, audit continuity, sequences and
UID counters. Do not reset counters or restore only accounts while leaving incompatible sessions/files.

A deployment rollback does not revert schema, generation or provider environment state. After an IT
rotation, pre-Phase-6 auth is unsupported because it ignores generation/binding. Keep a generation-aware
rollback image; follow IT-OPERATIONS.md for bounded owner unlock/generation repair with sessions revoked
and a mandatory audit. Test a full backup restore separately before production reliance.

Mandatory logs retain indefinitely. Export-then-prune for mandatory rows, portable export/import/verify,
provider disaster recovery and production restore drills remain deferred/unverified. Budget reporting
is a soft warning; it neither discards audits nor guarantees free-tier capacity.
