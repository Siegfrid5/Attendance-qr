# Append-only logs and bounded retention

Runtime credentials have SELECT/INSERT on logs. UPDATE/DELETE/TRUNCATE triggers protect
append-only records; an IT application account cannot bypass them. Audit insertion,
account/post mutation and session revocation remain atomic and are not configurable.

Wireless RLS further restricts visibility: the public site cannot read protected IT audits.
The database stamps their trusted source. Direct-profile events identify the single IT seat
and session with no human operator reference; Cloudflare events bind the verified operator
reference. Neither profile accepts a caller-supplied audit identity. Owner mode/profile
cutovers commit epoch changes, IT revocation and mandatory audits together. See
[Overwatch security rules](OVERWATCH-API-SECURITY.md).

Phase 3 supersedes the former global retention setting. Mandatory events retain indefinitely:
IT actions/sign-in events, successful authentication, logout/revocation, lockout transitions,
password/account mutations, post/domain-module mutations and explicit host maintenance. Existing records
are classified mandatory/legacy without rewriting their contents.

Limitable kinds are guest_visit, permission_denial, read, password_failure, session_failure and application_error.
Mandatory classification wins for IT. Free defaults retain guest/read/denial events 30 days
and password failures 180 days. Ordinary session failures are disabled by default; enabling
them uses 180-day retention. Standard uses 90 days for guest/read/denial events; unbounded
retains all kinds indefinitely. Limits override these starting values.

Each limitable kind has one enable switch in `config/limits.config.ts`:
`overrides.logging.<kind>.enabled`, such as `overrides.logging.guest_visit.enabled` or
`overrides.logging.permission_denial.enabled`. Set it to `true` or `false`; the former
`logging.guestVisits` and `logging.permissionDenials` options have been removed.
Mandatory events, including IT actions and mutations, bypass enable switches, sampling
and per-window admission caps.

Retention does not run automatically. With separate owner credentials in DATABASE_URL_DIRECT:

```sh
# Preview only: no deletion.
bun run maintenance logs --kind=guest_visit
# Explicit bounded deletion after reviewing the preview.
bun run maintenance logs --kind=guest_visit --batch=100 --apply --actor=operator-id
# Report size and candidates without deleting.
bun run maintenance budget
# Preview/apply expired or revoked session cleanup.
bun run maintenance sessions
bun run maintenance sessions --batch=500 --apply --actor=operator-id
```

The provided log procedure refuses mandatory kinds and selects only event_class=limitable.
Its transaction sets a 250 ms lock_timeout and 1-second statement_timeout, disables only
logs_append_only, deletes at most 100 eligible rows by default (maximum 500), restores the
trigger, inserts a mandatory maintenance event, and commits. The maintenance event includes
the operator identifier and deleted count in its action. Failure, lock timeout, statement
timeout or audit-insertion failure rolls back rows and trigger state together.

Disabling the guard takes a table lock that temporarily blocks inserts. Small batches and
short timeouts bound this disruption; busy transactions can cause maintenance to abort.
Do not retry in a tight loop. No hooks, HTTP calls or external work run while the guard is
disabled. Preview is required operationally; apply recomputes eligibility in its transaction.

Host session cleanup deletes at most 500 expired/revoked rows by default (maximum 1,000),
preserves historical log identifiers and inserts one mandatory event for a nonempty batch.
Guest issuance separately removes at most 50 expired/revoked guest rows with SKIP LOCKED
and writes **no cleanup audit**, so cookieless bots cannot create permanent maintenance rows.
Neither path is a scheduler. Supported retention never deletes mandatory events; privileged
database owners inherently remain capable of direct administrative SQL.

Tests cover both engines, runtime privilege denial, mandatory preservation, bounded deletion,
audit-failure rollback and trigger restoration. Real Postgres additionally verifies lock and
statement timeouts and that blocked inserts resume after rollback.

## Post/file cleanup is separate

Post soft deletion, version pruning and permanent purge use the Phase 4 post/IT cleanup
services. They do not delete log rows. A purge requires a reviewed, signed exact selection
and commits its mandatory audit with database removal/file-deletion state. Physical file
cleanup occurs afterward; failed deletion remains visible and charged. Host storage cleanup
and legacy reconciliation are described in [database setup](DATABASE.md#phase-4-private-storage-and-migration-0005).
History-depth targets do not automatically prune posts, files or audits.

Mandatory logs will eventually outgrow a finite database. The export-then-prune toolkit,
including a record of what was exported, remains deferred. Current retention commands cannot
prune mandatory events; budget reports do not silently discard them.

## Owner authority

Append-only enforcement is the normal application contract. The developer/object owner retains
SQL authority to replace it deliberately. DATABASE.md documents bounded transactional guard
suspension, a reviewed deletion, a maintenance event and restoration, including rollback. This
exception is not automatic mandatory-log pruning. Future IT dashboard export/maintenance tools
will use explicit authorized server operations; raw owner credentials never reach the browser.

## Phase 5 admission before ordinary audit rows

The request-scoped logger applies persistent per-key/window caps to ordinary denial/read
rows after configured sampling. Free starts at 30 denials and 60 reads per key/minute;
standard starts at 120/300. Mandatory classification (including IT) bypasses those caps.
Admitted ordinary password failures remain 100% sampled with 180-day retention; authentication
admission limits attempts first. Repeated already-locked requests do not create new lockout
transition events. Successful validation and ordinary invalid credentials stay silent by default.

Guest issuance throttling can fall back to public anonymous context without creating a UID,
session or visit. Login and its independent CSRF challenge do not need a guest session.
Expired rate windows use bounded opportunistic deletion with no audit per request; explicit
host maintenance rates writes a mandatory event for a nonempty batch. These controls limit
volume; they never weaken mutation-plus-audit transactions or prune mandatory history.

## Application diagnostics

application_error is limitable for ordinary actors and mandatory for IT, preserving IT audit
precedence. Free retains ordinary diagnostics 30 days and admits 30 per actor/IP per minute;
standard uses 90 days/120; unbounded has no cap or expiry. These policies remain configurable.
The owner retention command accepts --kind=application_error. Existing append-only protections
and mandatory retention are unchanged. Diagnostic rows use outcome error, a generated request
reference in target_uid, a trusted module ID when available and an action such as
request_failed:get:database_error. They contain no raw exception, URL, body or credentials.
Post-commit observers do not navigate the browser and do not run for diagnostic insertions.
