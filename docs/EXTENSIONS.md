# Developer-owned extension scaffolds

These entry points deliberately fail until a developer implements and verifies them.
Their presence documents where optional work belongs; configuration names do not install
providers, load implementations or promise backend compatibility. Keep unsupported selections
fail-fast. Dovetail supplies the implemented backends listed in README.md.

## Database and storage

- SQLite: adapters/database/sqlite.adapter.ts. Implement the DatabaseAdapter/transaction
  contracts in core/lib/db.ts and wire the implementation in server/factory.ts. The current
  contract, core SQL, migrations, advisory locks and privilege guarantees are PostgreSQL-oriented;
  SQLite requires a coordinated port, not just a connection replacement. Run applicable
  adapter contracts and prove equivalent atomicity, concurrency and privilege boundaries.
- S3: adapters/storage/s3.adapter.ts. Implement StorageAdapter from
  adapters/storage/storage.interface.ts and wire server composition plus host/operator tools.
  Preserve private objects, enforced upload ceilings, capability expiry, bounded reads,
  immutable copies, quota accounting and safe retry/deletion semantics. Run storage contracts
  with disposable fixtures, then explicitly verify the intended provider configuration.
- Other hosting: no Lambda implementation is supplied. Adapt the standard createApp fetch
  handler and host lifecycle. Define trusted client-IP rules, serve assets with the existing
  security headers and reuse warm infrastructure. Follow ARCHITECTURE.md's adapter checklist
  and HOSTING.md; verify routing, cookies, private storage, cleanup and platform packaging.

## Overwatch clients

The existing dashboard and shared HTTP API support integrated, disabled and separate-head
deployments; this is implemented support, not an adapter placeholder. Use the
[deployment guide](OVERWATCH-DEPLOYMENT.md), [security contract](OVERWATCH-API-SECURITY.md)
and generated [OpenAPI description](overwatch.openapi.json). There is no independently
packaged dashboard or published SDK. A custom client must preserve the API/session/CSRF
contract; it cannot establish IT authority by sending a role, installation or audience in JSON.
Custom domain views/routes still require compatible trusted code on the head.

## Identity strategies

core/uid/strategies/alphabetical.ts and hashed.ts are optional implementation markers.
The default formatter already supports letter role codes. Follow UID-SYSTEM.md before wiring
another strategy: review public-ID validation, preserve committed IDs/references/counters and
test mixed formats, role changes and collisions. UID formatting grants no permissions.

## Portable bundles

core/portability contains export/import/verify, manifest and schema-version markers.
They are not a finished interface: inputs, outputs and compatibility policy must be designed
for the developer's data and supported backends before implementation.

Define a versioned data/file manifest that includes custom module relationships and retained
files. Specify validation, conflict handling, identity preservation, migration compatibility
and failure recovery. Keep credentials and executable code out of bundles. Existing
append-only audit guarantees and restricted database privileges must survive import/restore.
Wire reviewed, owner-side operations into scripts/export.ts, import.ts and verify.ts;
do not expose owner credentials or an unrestricted import endpoint through a module.
Verify invalid/tampered inputs, failed imports, rollback/recovery and an actual data-plus-file
restore. These are extension requirements, not claims that the current stubs implement them.
