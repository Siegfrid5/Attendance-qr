# Phase 4 — Posts, Modules and Storage

Implementation branch: `codex/phase-4-posts-modules`, based on `a5017128052640247d69549e72762161df309162`. GitHub was checked directly: [main Actions run 38569008053](https://github.com/Siegfrid5/Dovetail/actions/runs/38569008053) completed successfully at that exact SHA. Implementation evidence was captured before publication; actual Phase 4 Actions results are recorded separately below.

## Delivered backend

- Typed trusted module definitions/registry, filesystem discovery compatible with Bun/Node and explicit database metadata synchronization. Files remain authoritative; unavailable definitions fail closed without deleting posts.
- Post creation, authorized reads/lists, optimistic revisions, updates, soft deletion/restoration, recoverable snapshots and current-editor history restoration/downloads. Identity stays immutable. Successful allocation, mutation, previous snapshot and mandatory audit commit atomically; rejected/rolled-back creates consume no counter.
- Safe-integer/UTF-8 content handling and signature-checked JPEG, PNG, GIF, WebP, PDF, DOCX, XLSX and PPTX. Unknown/mismatched, legacy Office and detected macro-enabled formats fail. Detection is not malware scanning or proof of macro absence.
- Injected StorageAdapter with private Supabase REST and local disk implementations; S3 remains a clear throwing stub. Supabase uses native fetch and the project Secret API key in `apikey`, without a runtime dependency or provider application-table grants.
- Actor/module/target/revision-bound upload preparation, conservative two-copy reservations, server-side size/type/SHA-256 verification and immutable publication. Storage calls stay outside SQL locks. Leases/fencing, known generated paths and charged failure state support retry/recovery.
- Exact HMAC-bound IT cleanup previews, five-minute expiry, scope/revision checks and replay protection. Default 100/max 500 affected rows count deleted posts/versions, audit inserts and possible file-state writes. Excess history is a manual cleanup target; edits never auto-prune it. Soft-delete before post purge.
- Bounded host file cleanup/reporting, explicit owner-attested legacy reconciliation, and idempotent safe-runtime grant refresh without password/attribute changes or loss of owner ADMIN/SET control.

## Verification baseline and final results

The unmodified branch point passed 115 unit / 15 embedded / 26 real tests with CI=true against local Postgres 17.11 (156 total; 78.38 seconds). A separately preserved exact branch-point source snapshot ran without database configuration: 115 unit / 15 embedded passed, 26 real skipped, zero failures (55.93 seconds). Bun 1.3.14 and native Node 22.20.0 compatibility checks passed. Initial strict typechecking passed.

Final counts and source fingerprint are recorded below. The additional owner CLI split intentionally adds one test: Bun CLI validation always runs; the native Node import check explicitly skips locally when Node is unavailable and is mandatory in CI. New module/storage/native compatibility and shared contract tests add coverage without relaxing earlier deadlines/assertions. Existing exact object/RLS/budget counts are extended for the new table.

## Migration and protected history

Only new migration `0005_phase4_posts_modules_storage.sql`, its new snapshot and an appended journal entry are added. Existing SQL, four earlier snapshots, policy JSON vectors and bun.lock are byte-identical to baseline. No dependency versions or runtime/dev/optional dependencies change. Drizzle generation reports no remaining schema changes.

The migration adds post revisions, explicit version file keys and storage lifecycle/accounting/expiry/lease/deletion metadata. Existing file references become unreconciled, unknown-size records. Quota-enabled uploads fail clearly until host inspection; existing data is neither renamed nor discarded. New RLS and grant inventory cover 15 grantable objects and eight application tables. Owner SQL still controls schema and recovery; runtime cannot truncate or edit guards/ledger.

## Specification decisions

One inline value or one file is stored per post. Central grants remain authoritative; module permissions restrict only, with IT override. Anonymous reads require explicit public opt-in plus central view-only grant and module visibility; they gain no identity, trash, history or protected access. Session tightening never extends global deadlines. Actor context is a trusted internal API input; Phase 5 must authenticate it rather than accepting body-supplied UIDs.

Revision/version IDs are decimal strings for bigint-safe JSON. History restoration creates a new recoverable snapshot and rechecks current contracts. The version target is manual, not automatic retention. Storage quotas count retained objects once, plus staging/reservations. New upload admission reserves two enforced bucket ceilings, intentionally exceeding a small file's claimed size. Staging charges survive until real capability expiry and confirmed deletion. Quota exhaustion does not block reads, text changes or restoration of retained files.

Cleanup row budgeting conservatively includes audit and potential file-state writes. No route, scheduler, dashboard, login flow or module scaffold is introduced. Local capability handlers are tested directly. Owner reconciliation is a deliberate attestation of personally inspected metadata, never automatic guessing of legacy sizes.

## Remaining limits and follow-ups

- Phase 4 GitHub Actions is now verified for the initial published revision; see the publication evidence below. Local and hosted evidence remain separately scoped.
- HTTP routing, CSRF/Origin checks around endpoints, request/guest/login/denial rate limiting, trusted platform IP parsing, React views, login-time rehash and resumable uploads remain Phase 5/deferred work. Apply bounded upload request timeouts when mounting disk handlers.
- IT bootstrap/recovery UI and deployment remain later phases. Current test IT accounts exist only inside isolated fixtures.
- File detection does not certify document structure, safety or lack of hidden macros. Add an external scanning service if a product needs it.
- Issued signed URLs and provider caches cannot promise instantaneous revocation. Keep private roots/buckets and stable enforced bucket ceilings while tokens live; configure clock synchronization.
- No atomic transaction spans SQL and Storage. Bounded adapter operations, leases, immutable keys and visible charged lifecycle state reduce ambiguity; operators must inspect uncertain remote state after crashes/timeouts. No automatic bucket emptying or provider-table SQL is provided.
- Production throughput, network latency, provider quota accounting, live cache behavior, bucket-ceiling changes and disaster recovery remain unverified. Long-running servers should tune database pool size above the serverless default of one as already documented.
- Mandatory logs remain indefinitely retained. The deferred owner/IT export-then-prune toolkit must record what was exported before allowing reviewed old mandatory-log removal. Storage lifecycle tombstones also add database rows; monitor the database budget.
- Supabase Data API disabling is user-confirmed, not agent dashboard verification. Production region selection and deployment-time confirmation stay open. The Node password-test timeout watch is retained.


## Final local evidence

| Verification | Before | After |
| --- | --- | --- |
| Unit, with Node installed | 115 pass / 0 skip / 0 fail | 137 pass / 0 skip / 0 fail |
| Embedded Postgres | 15 pass / 0 skip / 0 fail | 22 pass / 0 skip / 0 fail |
| Real Postgres, CI=true + local URL | 26 pass / 0 skip / 0 fail | 37 pass / 0 skip / 0 fail |
| Without database URL or CI | 130 pass / 26 real skips / 0 fail | 159 pass / 37 real skips / 0 fail |
| Strict typecheck | Clean | Clean |
| Native Node 22.20.0 | Password/digest/CSRF/import checks pass | Same checks plus Phase 4 native imports and file detection pass |
| Drizzle generation | No changes | No further schema changes after new 0005 |
| Earlier SQL/snapshots/vectors/lockfile | Baseline hashes captured | Byte-identical |

Final configured suite: **196 pass, 0 skip, 0 fail**, 148.72 seconds. Final no-database suite: **159 pass, 37 skip, 0 fail**, 89.10 seconds. Both use Bun 1.3.14; configured tests use local Docker Postgres 17.11 and isolated schemas. Node 22.20.0 verifies Bun hashes and vice versa, optional-backend failure behavior, session digests/CSRF and native TypeScript imports. A separate actual close/reopen probe verified post revision/value, historical file references and storage lifecycle persistence. The real edit-race test also now opens a fresh restricted connection to assert persisted revision.

The new unit cases cover module contracts/discovery, grant intersection, public/session restrictions, exact UTF-8/safe-integer checks, modern Office/macro signatures, capability tampering/expiry/method binding, private disk create-only writes/path/symlink protection, Supabase key/ceiling/metadata handling and the S3 stub. Seven new shared cases run unchanged in both SQL tiers: posts/history/revisions; rollback/counters; signed IT cleanup; private disk accounting; upload failure recovery/quotas; owner runtime refresh; legacy upgrade. Four new real cases cover concurrent edits/reconnection, permission changes during promotion, quota contention and completion/cleanup exclusion. Earlier assertions/timeouts remain; exact inventory/RLS/budget counts extend to the added table.

A focused Node-unavailable probe passed **7 Bun/owner cases**, explicitly skipped the **2 native Node cases**, and printed prominent notices. These skips are separate from the standard results above, where Node is installed and no Node checks skip. CI continues to require Node and a reachable real database. No assertions were weakened or deadlines increased.

During development the shared tests caught SQL JSON-null versus SQL NULL handling for file payloads and old seven-table budget expectations. These were corrected before the final green suite. No earlier migration, snapshot, policy vector or dependency changed. No unresolved compiler finding was introduced.

### Source and safety

Final executable/test/schema/config source fingerprint (SHA-256, sorted TS/SQL/JSON/YAML paths and contents plus bun.lock):

9e9decf316e23b9c1337441f16046a9a62f08c5b3d9ee86f5976b2ec784d68f7

Ignored .local/phase4-* tooling preserves baseline hashes, logs, source snapshot, reconnect probe and credential-free verification reports. Original Phase 3.5 tooling is unchanged. Actual environment secret values were checked against tracked/new review files without printing them: zero matches. .env and .local remain ignored, .env is untracked, and .env.example contains placeholders only. At this implementation-verification checkpoint, no commits, push, tag or Phase 5 work had occurred. Publication subsequently followed separate authorization, as recorded below.

## Hosted evidence — separate from local and Actions

One complete final-source acceptance run passed **10/10 checks, zero failures, zero skips and zero cleanup errors**, in **217.81 seconds**, on project kibwubxqbiciflunmfvd, Postgres **17.11**. Its source fingerprint matches the final local source above. This is a dedicated ten-check hosted Storage acceptance contract, not a claim that all 37 real-tier cases ran on Supabase. All 37 ran against local Postgres.

Checks cover: private bucket and enforced ceiling; actual isolated migrations/15-object privilege inventory/eight application RLS tables; restricted LOGIN through the transaction pooler with unprepared queries; signed staging upload and two-copy reservation; verified immutable publication/idempotent completion; fresh authorized download; retained history/restoration; provider size/type/quota rejection; exact IT purge with surviving logs; expiry-gated physical cleanup and released charges. Test-only expiry advancement is documented in DATABASE.md; the whole disposable bucket is removed afterward, invalidating its token namespace.

Observed object metadata: private, max-age=0, no-store. Signed responses omitted Cache-Control and used Expires; the final observed lifetime was **59 seconds against the provider response Date**. The run exposed approximately 70 seconds of workstation/provider clock skew. Upload cleanup now persists the actual provider token expiry plus a safety minute before returning its capability; it does not rely on a local guess of provider expiry. No system clock was changed.

Historical evidence remains preserved: an initial ten-check run passed before adding cache assertions (191.65 seconds); a new header assumption failed after five passes (134.85 seconds); its first correction exposed local-clock skew after five passes (144.06 seconds). These were investigated through provider source and a separate guarded cache diagnostic. Final assertions check real no-store object metadata and provider-clock expiry rather than dropping cache checks or increasing deadlines. Every failed run and diagnostic cleaned its own resources.

Final read-only verification: **zero leftover fixture schemas/roles**, all **five bucket recovery receipts complete**, and **zero test buckets left**. The hosted application's public schema still has its original **five migrations and 14 Dovetail objects**; 0005/storage_objects was not applied there. Existing data/RLS snapshots matched, provider/default exposure for Dovetail objects remained zero, and persistent owner ADMIN/SET authority remained intact. The unrelated provider function public.rls_auto_enable() retains its existing grants; it is outside Dovetail's repair inventory and was deliberately untouched. The exhaustive isolated-schema regression remains unfiltered and checks every fixture object.

Whole hosted database size after cleanup: **12,211,891 bytes** (about 11.65 MiB), including provider/system space. This is an observed database report, not a provider billing/quota measurement or performance guarantee. Data API remains user-confirmed disabled. At the hosted-verification checkpoint Actions had not yet run; the separately authorized publication results follow below.

## Changed files

- `.env.example`
- `.github/workflows/test.yml`
- `README.md`
- `adapters/contract-tests/catalog-privileges.contract.ts`
- `adapters/contract-tests/database.contract.ts`
- `adapters/contract-tests/maintenance.contract.ts`
- `adapters/contract-tests/posts.contract.ts`
- `adapters/storage/local.adapter.ts`
- `adapters/storage/s3.adapter.ts`
- `adapters/storage/storage.interface.ts`
- `adapters/storage/supabase.adapter.ts`
- `core/errors/index.ts`
- `core/lib/capabilities.ts`
- `core/lib/modules.ts`
- `core/lib/validate.ts`
- `core/modules/registry.ts`
- `core/posts/authority.ts`
- `core/posts/content.ts`
- `core/posts/post.service.ts`
- `core/storage/cleanup.ts`
- `core/storage/uploads.ts`
- `db/migrations/0005_phase4_posts_modules_storage.sql`
- `db/migrations/meta/0005_snapshot.json`
- `db/migrations/meta/_journal.json`
- `db/schema/index.ts`
- `docs/ADD-MODULE.md`
- `docs/ARCHITECTURE.md`
- `docs/DATABASE.md`
- `docs/DEPENDENCIES.md`
- `docs/PHASE-4.md`
- `docs/UID-SYSTEM.md`
- `docs/LOG-RETENTION.md`
- `docs/SPEC-DECISIONS.md`
- `package.json`
- `scripts/database-admin.ts`
- `scripts/maintenance.ts`
- `scripts/migrate.ts`
- `scripts/storage-maintenance.ts`
- `scripts/verify-storage.ts`
- `tests/embedded/posts.test.ts`
- `tests/helpers/office.ts`
- `tests/helpers/phase4.ts`
- `tests/helpers/runtime.ts`
- `tests/postgres/posts-concurrency.test.ts`
- `tests/postgres/posts.test.ts`
- `tests/unit/database-admin.test.ts`
- `tests/unit/phase4-node.test.ts`
- `tests/unit/phase4.test.ts`

## Documentation refresh before publication

README and the architecture map now describe the implemented backend by directory, contract
owner and configuration responsibility. Module authoring, database deployment state, UID
transactions, dependencies, retention and the decision trail have been reconciled with Phase 4.
Historical reports/results remain unchanged; Actions was still unverified at this refresh and
hosted public was still at 0004. This documentation-only follow-up changes no executable source or test evidence.

## Publication evidence — 2026-10-14

[PR #9](https://github.com/Siegfrid5/Dovetail/pull/9) publishes the five logical implementation
commits below. The initial published head is 7dd0784af21aec99737b3823e3f0bf7cc1ba4e87. Both
[push Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38589714761) and
[pull-request Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/38589767323) completed
successfully at that head on Linux. The PR test job took 1 minute 36 seconds.

| Required check | Actual Actions result |
| --- | --- |
| Strict TypeScript and source inventory | Passed |
| Unit, including required Bun/Node compatibility | 137 pass / 0 skip / 0 fail |
| Embedded Postgres | 22 pass / 0 skip / 0 fail |
| Real Postgres 17 service | 37 pass / 0 skip / 0 fail |
| Native Node 22.20.0 import smoke check | Passed |

- c7d6f41 — Add Phase 4 schema and restricted runtime privileges.
- 1ccafed — Implement trusted modules and revision-checked posts.
- 2b26fc5 — Add private uploads, quota accounting and reviewed cleanup.
- 988ba4c — Verify Phase 4 contracts, races and native runtime compatibility.
- 7dd0784 — Document current framework structure and Phase 4 verification.

A documentation-only follow-up records this actual evidence and removes stale pending-CI
wording. It changes no executable source or tests; checks on its head must also pass before
merge. Review covered the migration/grant inventory, authoritative post checks and revisions,
Storage/accounting boundaries, signed cleanup and test/CI coverage. No blocking issue was found.

GitHub emitted non-failing runner notices about checkout@v4's action runtime and the upcoming
ubuntu-latest image transition; the application tests still used the explicitly pinned Bun
and Node versions. These are future CI maintenance items, not failed compatibility checks.
No hosted public migration, tag or Phase 5 work is part of publication.
