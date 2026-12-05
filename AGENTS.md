# Working in Dovetail

This guidance applies repository-wide. Dovetail is a modular monolith chassis: developers
own the application code, configuration and SQL; shared services enforce runtime contracts.

## Start here

1. Read [README.md](README.md) for setup and supported implementations.
2. Read [the developer starting guide](docs/START-HERE.md) for roles, modules and request flow.
3. Follow [module authoring](docs/ADD-MODULE.md) for the feature you are building.
4. Consult [architecture](docs/ARCHITECTURE.md), [database](docs/DATABASE.md) and
   [extension status](docs/EXTENSIONS.md) when changing those boundaries.

Read the actual exports, immediate callers and relevant tests before editing. Documentation
is a map; verify behavior against the checkout. Record the commit and existing changes.

## Build the requested website

- State unresolved requirements and assumptions; define acceptance examples before coding.
- Map website users to existing roles and admin subsets. Record ownership, organization/event
  scope and workflow rules belong in domain services. A module grant alone cannot establish them.
- Keep website features in `modules/<id>/`, with schema definitions in `db/schema/` and new
  migrations in `db/migrations/`. Follow existing paths for models, views and controllers.
- Reuse existing services and contracts. Make shared chassis changes only for concrete needs.
- Keep changes scoped; preserve user work. Use strict TypeScript, explicit function return
  types, validated external input and meaningful error handling. Do not introduce `any`.

## Preserve the contracts

- Overwatch is the single protected `IT` seat with full module actions. Keep its authentication,
  session, MFA and audit protections. Role authority comes from current account state, not UID text.
- Use the existing session bridge at the HTTP boundary; call `authorizeModule` inside domain
  service transactions. Validate ownership and business rules there; browser controls are not authorization.
- Commit mutations and mandatory audits together through the existing logger transaction.
  Post-commit hooks are observers. Keep credentials, private input and raw error details out of logs.
- Keep runtime database access restricted. Owner URLs, DDL, provisioning and recovery stay
  host-side. Preserve applied migration history, grants/RLS and private storage lifecycle rules.
- Keep server code and private configuration out of browser imports. Never expose secrets in
  source, generated assets, test output or commits. `.local/` and private environment files stay ignored.
- Extension placeholders are intentional. A configuration name does not implement or wire an
  adapter; follow the extension checklist when the website actually needs one.

## Verify and report

Use README's checks appropriate to the change. Database tests require a dedicated disposable
database; hosted verification and deployment require authorization within the task. For docs,
check paths and claims against code. Report changes, passed checks, skipped checks and remaining
requirements accurately; predictions and untested behavior are not verified results.
