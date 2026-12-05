# Phase 1 review report

Accepted 2026-10-12 (Asia/Shanghai). This report records the accepted Phase 1 baseline; see PHASE-2.md for subsequent work.

The foundation includes exact dependency pins/lockfile, developer configuration, five library
boundaries, errors, seven-table schema and checked-in migrations, Postgres/Supabase adapters,
and atomic account/guest/global-post UIDs. Approved specification differences are recorded
section by section in [SPEC-DECISIONS.md](SPEC-DECISIONS.md). Deferred scope is in the root README;
placeholder directory READMEs and future-only guides were removed before publication.

## Local verification

Windows, Bun 1.3.14; PGlite 0.5.8; Docker PostgreSQL 17.11 using the postgres:17 major pin.

| Tier | TEST_DATABASE_URL + CI=true | No database URL |
| --- | --- | --- |
| Unit | 11 passed | 11 passed |
| Embedded Postgres | 3 passed | 3 passed |
| Real Postgres | 3 passed | 3 explicitly skipped |
| Total | 17 passed, 0 skipped, 0 failed; 195 assertions | 14 passed, 3 skipped, 0 failed; 139 assertions |

Additional checks: frozen-lockfile install; Node imports and actual ORM/raw-SQL transaction
rollback against isolated Postgres; Compose validation. Missing CI URL, missing test:db URL,
and unreachable supplied URL all failed as required. Test schemas and created roles were cleaned up.

## GitHub Actions verification

The [first run](https://github.com/Siegfrid5/Dovetail/actions/runs/38166018069) passed on
2026-10-12 (Asia/Shanghai), at commit 2768ffd: 11 unit, 3 embedded and 3 real-Postgres
tests passed; 0 skipped, 0 failed, 195 assertions. Frozen-lockfile installation and Node
imports also passed. The repository is private; the requested description and ten topics are set.

## Follow-up assertion coverage

IT and append-only guards already ran in the shared schema contract on real Postgres.
The restricted-role test previously ran only in PGlite; it now lives in
`adapters/contract-tests/privileges.contract.js`, invoked by both database tiers.
Its owner connection is used only for setup/cleanup. Every restricted query uses
`SET LOCAL ROLE` in the same transaction as the operation, so it also works with the
adapter's pooling boundary. Assertions confirm the effective identity and all five
restricted role flags, rather than treating a superuser failure as a privilege check.

| Assertions | Unit | Embedded | Real Postgres |
| --- | --- | --- | --- |
| UID/config/import boundaries, including direct-URL requirement | Yes | — | — |
| Actual migrations and idempotence; ORM/raw SQL visibility, commit and rollback | — | Yes | Yes |
| Owner-level IT duplicate, deletion, demotion, suspended/deleted status, UID change and accounts truncation rejected; username update allowed | — | Yes | Yes |
| Owner-level log UPDATE, DELETE and TRUNCATE rejected; actor/target/session identifiers retained after post purge | — | Yes | Yes |
| Counters survive deletion, are monotonic, cannot be deleted/truncated, and preserve bigint precision; seven RLS-enabled tables | — | Yes | Yes |
| Runtime identity equals dovetail_runtime; NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOINHERIT/NOBYPASSRLS confirmed | — | Yes | Yes |
| Runtime counter increment, IT insertion, log insertion/read permitted | — | Yes | Yes |
| Runtime CREATE TABLE, CREATE SCHEMA, DROP TABLE, disabling account RLS or log trigger rejected | — | Yes | Yes |
| Runtime TRUNCATE accounts CASCADE, logs and uid_counter rejected | — | Yes | Yes |
| Runtime IT duplicate, deletion, demotion, suspended/deleted status and UID change rejected; IT stays unchanged | — | Yes | Yes |
| Runtime log UPDATE and DELETE rejected; original log action remains unchanged | — | Yes | Yes |
| Anonymous role with SELECT grant sees no logs via RLS and cannot insert a log | — | Yes | Yes |
| Privileged bounded retention: rollback restores rows/trigger; commit restores guard and appends maintenance event; DELETE/TRUNCATE rejected afterward | — | Yes | — |
| Eight independent connections allocate 200 unique UIDs; separate guest/post counters; reopened account counter returns 201 | — | — | Yes |
| Non-public migration schema does not create public tables | — | Yes | — |

`core/uid/strategies/hashed.js` and `adapters/database/sqlite.adapter.js` were inspected:
both explicitly say not implemented and only throw NotImplementedError. No partial logic exists.

## Unverified

- **Supabase endpoints:** no project exists yet. Verify unprepared runtime queries
  (prepare: false, one application connection, transaction-scoped state) against its actual
  transaction pooler and migrations against its direct DATABASE_URL_DIRECT. Confirm its
  server_version major matches the documented major-17 target when provisioning the project.
- **Phase 2 Supabase advisory lock:** schema-scoped account mutation locks have been tested
  on ordinary Postgres, but not through an actual Supabase transaction pooler.

Update items only after observing and recording their actual results.

## Safety review

.env and other environment files, dependencies, local data and diagnostics are ignored;
only placeholder .env.example is tracked. bun.lock is tracked and not ignored. Whole-tree
secret-pattern scans found only placeholders, local/CI test credentials and dependency fixtures.
No real credentials, database data or diagnostic output are included. History stays on main
without rewriting; prior commits are 895a503, cd5e012 and ede0635.
