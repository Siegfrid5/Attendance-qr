# Start building with Dovetail

Start here if you have cloned Dovetail and want to build a website, either yourself or with
a coding agent. [README](../README.md) explains installation and local startup;
[AGENTS.md](../AGENTS.md) gives repository-wide working guidance.

## What you are building on

Dovetail is a modular monolith: one application combines a React frontend, a Hono backend,
trusted feature modules and shared infrastructure. A module can own several related screens
and operations, such as a store, scanner or event workspace. The starter supplies working
authentication, permissions, sessions, auditing, content and private-file services.

Website-specific relationships, approval rules, calculations, integrations and UI still
need implementation. Use the supplied backend contracts and explicit composition points;
the [extension guide](EXTENSIONS.md) distinguishes implemented adapters from placeholders.

For a new website, use a dedicated checkout/repository and its own environment, application
database and storage. Preserve the chassis's migration history. Historical verification
fixtures and their credentials are not a new website's development environment.

Select the developer-controlled [Overwatch placement](OVERWATCH-DEPLOYMENT.md) before
deployment: `local` keeps the protected dashboard integrated (including on a hosted site),
`headless` disables all application IT access, and `wireless` serves the existing dashboard
from a second deployment. Wireless can share the website's Supabase database using separate
restricted SQL logins and session secrets; only the head receives IT factors. Direct access
needs no Cloudflare account; the Cloudflare profile is an explicit optional admission layer.
These are owner-controlled configurations, not choices an IT session can change.

## First steps after cloning

1. Record the checked-out commit and existing changes. Read the website requirements and
   write a few observable acceptance examples. Resolve missing business rules with the owner;
   keep assumptions visible until they are confirmed.
2. For Attendance QR, follow the [feeding app’s local setup](../README.md#run-locally).
   For a standard chassis installation, follow [native development](HOSTING.md#native-development-and-production)
   and [IT setup](IT-OPERATIONS.md) for private storage, IT bootstrap and authenticator
   enrollment. Confirm the chosen site runs before adding a feature.
3. Map the website's users, modules and records as described below. Decide which data is
   public, private to its creator, or limited to an organization, event or other business scope.
4. Build one complete user journey through the database, service, HTTP route and UI. Include
   its denied-access cases and audit behavior. Continue through the remaining requirements
   in subsequent milestones; the first journey does not replace the full specification.

## Website users and the existing hierarchy

The persisted role names are `IT`, `admin`, `member` and `view-only`. Their configuration
and enforcement live in [roles](../config/roles.config.ts),
[permissions](../config/permissions.config.ts),
[account validation](../core/accounts/account.model.ts) and
[the policy engine](../core/rbac/policy-engine.ts).

- **Developer / host operator:** owns code, configuration, infrastructure and owner SQL.
  This authority is separate from an application's signed-in role. Migrations and recovery
  are host operations; they are not Overwatch dashboard features.
- **Overwatch (`IT`):** one protected account, created explicitly by bootstrap. It has full
  module actions, including business-data writes and diagnostics. Its grants override module
  permission restrictions; authentication, valid sessions, MFA, audits and data-integrity
  rules still apply. Build domain views that also support IT inspection.
- **Admins (`admin`):** client officers or operators. Central module/action grants define
  their capabilities. An optional named admin subset narrows those grants. An account has
  one role and at most one admin subset; several responsibilities can use a combined subset
  and/or explicit domain assignments. Subsets cannot grant more than the admin role permits.
- **Members (`member`):** signed-in website users. Explicit grants permit module actions;
  each domain service must also enforce record ownership and business scope. Content/post
  services already implement their own ownership and visibility rules.
- **Read-only accounts and guests:** registered `view-only` accounts and ephemeral guest
  sessions are distinct identities but share read-only policy. Guests need no account row.
  Explicit public reads may also use anonymous context without an actor. `guest` is not an
  additional persisted role. Guest writes, such as checkout or public comments, need an
  explicit design beyond the current read-only grants; `publicRead` does not enable writes.

Do not infer authority from a UID prefix, a displayed job title, hidden buttons or a role
submitted by the browser. Website titles such as Treasurer belong in configured subsets
or domain assignments. Approvals and separation of duties also need service-level checks;
the existing module actions are `view`, `create`, `update` and `delete`.

The current SQL guarantees at most one IT seat; an empty database has none until bootstrap.
See [IT operations](IT-OPERATIONS.md) for its protected login and handover procedure.

## Models, views and controllers in this repository

Use MVC as a way to find responsibilities in the existing layout:

- **Model and business behavior:** relational definitions in `db/schema/`, append-only
  migration history in `db/migrations/`, and feature services in
  `modules/<id>/server/service.ts` when needed. Reuse `core/` services for shared behavior.
- **Controller / transport:** `modules/<id>/server/routes.ts` validates HTTP input, obtains
  trusted session context and calls the service. [server/modules.ts](../server/modules.ts)
  mounts registered handlers below `/api/modules/<id>` with session/CSRF handling.
- **View:** `modules/<id>/client/module.tsx` exports the module's React view. Related client
  components can live alongside it. Reuse `client/src/` for shared UI, auth and the API client.

A typical authenticated mutation follows this path:

```mermaid
flowchart LR
    View[React view] --> Client[Browser API client]
    Client --> HTTP[HTTP admission, session and CSRF checks]
    HTTP --> Route[Module route]
    Route --> Service[Service transaction: fresh authority, scope, workflow, write and audit]
    Service --> Database[Restricted database adapter]
```

Routes translate requests; services enforce business behavior. The service uses
[`authorizeModule`](../core/modules/authority.ts) in the same transaction as the operation,
then applies ownership, event/organization scope and workflow checks. For mutations,
[`logger.transaction`](../core/logging/logger.ts) commits domain changes and `tx.audit`
together. HTTP request traces alone do not supply an atomic mutation audit.

The server sends sanitized failures, with diagnostic references where applicable; Overwatch
can inspect the protected logs. Post-commit hooks observe committed events and do not decide
browser navigation. See [architecture](ARCHITECTURE.md) for the shared boundaries.

## Module identity, pages and relationships

A module has three separate registrations:

1. `modules/<id>/module.config.ts` defines trusted identity, one entry route, optional
   content support, restrictions and session rules. `bun run modules:sync` explicitly
   synchronizes its metadata into the database.
2. `modules/<id>/server/routes.ts` exports backend handlers, explicitly imported into
   [modules/server.ts](../modules/server.ts). Metadata synchronization does not load handlers.
3. `modules/<id>/client/module.tsx` exports its UI binding, collected by the client manifest.
   Builds generate the manifest; they do not migrate or synchronize database metadata.

The starter [React shell](../client/src/App.tsx) registers the module's declared entry route.
Additional screens and nested URLs need explicit routing/UI work. A route or a page does not
automatically create another permission boundary. The custom view also opens in the
admin/Overwatch module inspector; protect every backend operation regardless of its entry point.

Relationships between modules are website-specific. For example, a website might have
events and receipt submissions, with each receipt referencing an event and its submitter.
Define those relationships with appropriate keys, constraints and domain services. Check
access to the referenced event as well as the receipt; an event grant does not automatically
grant every related operation. Validate multi-record updates and their audits atomically.
Reuse a module's server service when sharing its business operation; keep trusted imports
out of client code. Use `import type` for shared types.

## Build the first feature

Use [ADD-MODULE.md](ADD-MODULE.md) for the detailed contracts. A small feature starts with:

```sh
bun run generate-module event-workspace
```

This previews the scaffold. Running the same command with `--apply` creates its definition,
server route and client view. It starts private, without posts or central grants. Then:

1. **Choose the data model.** Opt into posts for the shared content/revision/upload model,
   or use domain tables for relationships and workflows. Domain modules do not require
   artificial post rows. A service file is added when the feature needs business behavior.
2. **Define access.** Configure central role/module grants and any admin subsets. Module
   restrictions narrow grants; they do not create them. State which service checks enforce
   ownership, business scope, approval authority and valid state transitions.
3. **Add the data safely.** Append migrations and schema definitions for new records.
   Declare/export tables through [db/schema/index.ts](../db/schema/index.ts), the configured
   Drizzle schema entry point.
   Extend `dovetailObjects` in [scripts/migrate.ts](../scripts/migrate.ts), reviewed runtime
   grants, RLS/privilege checks and security fixtures for new objects. Apply migrations
   explicitly with owner credentials; serving functions retain restricted credentials.
4. **Wire the operation.** Implement the service, register its server export, and synchronize
   metadata explicitly. Reuse trusted `actorContext`, `body`, `send` and request services from
   [server/runtime.ts](../server/runtime.ts). Validate external input; actor IDs and roles
   in request bodies never establish authority.
5. **Build the view.** Use the existing [API client](../client/src/api/client.ts) and handle
   loading, empty, denied, validation and failure states. Use existing private upload services
   when their content model fits; arbitrary domain-file attachment needs deliberate integration
   with lifecycle accounting and download authorization.
6. **Verify the journey.** Check allowed roles, unauthorized users and another user's records,
   revoked sessions, failed writes and audit rollback, and IT inspection. Add workflow/concurrency
   cases the feature requires. Use README's verification tiers appropriate to the change.

The working relational example is [tests/helpers/domain-module.ts](../tests/helpers/domain-module.ts),
with its security cases in [tests/embedded/modules.test.ts](../tests/embedded/modules.test.ts).
It demonstrates routes, a service, fresh authorization and atomic audits. Its disposable test
DDL is fixture setup; a website's persistent schema belongs in reviewed migrations.

## Starting with a coding agent

Keep this guide as the shared reference for any coding harness. If the harness does not
automatically read `AGENTS.md`, explicitly ask it to read that file and this guide. There
is no requirement to maintain separate copies of the architecture for different agents.

Use a starting prompt such as:

> Read AGENTS.md, README.md, docs/START-HERE.md and docs/ADD-MODULE.md, then inspect the code
> relevant to this website specification. Record the current commit and existing changes.
> List unresolved requirements and assumptions. Map users to roles/subsets, features to
> modules, and records to tables/relationships. Propose the first complete user journey and
> its acceptance checks, then implement the agreed scope using the existing contracts.
> Preserve authentication, authorization, session, audit, storage and database privilege
> guarantees. Report what changed, what was verified and what remains incomplete.

Give the agent the actual website specification and infrastructure choices. Keep private
credentials in ignored local inputs rather than prompts. An agent should inspect the current
code instead of treating historical phase reports as proof that a new feature already works.
