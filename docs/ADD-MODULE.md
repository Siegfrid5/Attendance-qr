# Author a module

New to the chassis? Read [Start building with Dovetail](START-HERE.md) first for the role
mapping, MVC responsibilities, module relationships and first-feature sequence.

For [wireless Overwatch](OVERWATCH-DEPLOYMENT.md), deploy compatible trusted module
definitions, server handlers and client views on both site and head. The existing dashboard
is not a generic database explorer and no standalone SDK supplies missing domain views.
Obtain context through the session bridge and call `authorizeModule` inside domain
transactions; never manufacture IT authority from request JSON or omit session context to
bypass disabled/headless policy. Active IT permission overrides still require valid
installation/audience/epoch authority and all domain integrity checks.

Phase 5 supplies a registry-driven Hono API and React shell, with separate trusted server definitions
and client-only bindings. The starter includes landing, sign-in, news, admin-panel and it-dashboard.

Create a trusted `modules/news/module.config.ts`:

```ts
import type { ModuleDefinition } from '../../core/modules/registry.ts';
export default {
  id: 'news', name: 'News', route: '/news',
  dataTypes: ['string', 'image', 'pdf', 'office-file'],
  maximumBytes: 10 * 1024 * 1024,
  publicRead: false,
  display: { label: 'News', description: 'Editorial posts' },
  permissions: { member: ['view', 'create', 'update', 'delete'] },
  session: { authenticated: true, maximumAgeSeconds: 3600, idleSeconds: 900 },
} satisfies ModuleDefinition;
```

Use `discoverModules(absoluteModulesDirectory)` from `core/lib/modules.ts`, then explicitly call `registry.synchronize(database)`. Discovery imports trusted developer code, not uploaded or user-provided plugins. Symlinks and duplicate IDs/routes are rejected. IDs use lowercase letters/digits/hyphens; `accounts` is reserved. Routes are unique local lowercase paths. Stored metadata excludes executable callbacks. Removing a definition preserves its posts; ordinary reads and writes fail closed until it returns. Old metadata/routes can be inspected or changed by the SQL owner.

Central `config/permissions.config.ts` grants and admin subsets remain authoritative. Module permission entries only narrow those grants; an absent role entry adds no restriction and an empty array denies it. IT overrides permission restrictions. **IT can read all posts; an admin with a module view grant can read all visibilities in that module.** Members still need grants and own their mutations; configured cross-member reads recheck the creator's persisted identity and current member role, independently of UID prefixes. Session restrictions never extend stored global deadlines and require valid session context.

Module idle limits also check the session's longest observed idle gap. Once that limit is
exceeded, activity on another page cannot restore access; sign in again. Activity timestamps
are batched by `session.touchWindowSeconds`, so choose module idle limits above that window.

A definition accepts `integer`, `string`, `image`, `pdf`, `office-file`. Integers must be safe JavaScript integers. String limits use actual UTF-8 bytes. An optional trusted `ingestion` function transforms inline values before they are validated. Keep it deterministic and free of network/SQL side effects. Binary input uses the shared signature/size/hash verifier. Images start with JPEG, PNG, GIF and WebP; Office starts with DOCX, XLSX and PPTX. Unsupported/unknown, MIME-mismatched, legacy Office and detected macro-enabled content is rejected. Detection is not antivirus, document validity checking or proof that a file contains no macros.

Wire services with the same validated configuration and registry:

```ts
import { createPostService } from '../core/posts/post.service.ts';
import { createUploadService } from '../core/storage/uploads.ts';

// Host wiring supplies database, validated config, registry, storage and authenticated context.
const posts = createPostService({ database, config, registry, storage });
const context = { actorUid: authenticatedUid, sessionId: validatedSessionDigest, ip: trustedIp };
const post = await posts.create(context, 'news', {
  dataType: 'string', data: 'Hello', visibility: 'owner',
});
await posts.update(context, post.uid, post.revision, {
  dataType: 'string', data: 'Edited', visibility: 'owner',
});
```

`actorUid` is an internal trusted bridge input, not a body/query parameter. Services reload the account; callers must authenticate credentials and supply the session digest and trusted hosting IP. Do not pass raw bearer tokens. `revision` and version IDs are decimal strings so bigint precision survives JSON. Stale expected revisions throw `PostConflictError` with expected/actual revisions. UIDs, creator and module cannot change. Lists authorize before computing pagination or totals. `get(..., {includeDeleted:true})` additionally requires edit authority; ordinary lists exclude trash.

`versions`, `restoreVersion` and `downloadVersion` require current view and update authority. Restoring history creates another version and validates current module constraints. History depth is an IT cleanup target (free 20, standard 100), never a write limit or automatic deletion policy. Downloads of retained files remain authorized even when new upload reservations are full.

Construct `uploads` with `createUploadService({database, config, registry, storage, posts})`.
For binary content, call `uploads.prepare(context, {module, input:{dataType:'image', visibility:'owner'}})`, send bytes to its capability URL using its method/headers, then call `uploads.complete(context, id, optionalClaimedMime)`. Update intents additionally bind `targetUid` and `expectedRevision`. Clients never supply final paths. Completion verifies actual bytes and immutable publication, then attaches through the post service's fresh authority/revision check. Normal post creation with an upload ID requires a verified matching intent; caller-provided storage keys are rejected.

IT capabilities use the authenticated same-origin file proxy, capped at 4 MiB per upload;
ordinary capabilities retain their provider transport and limits. Follow returned method,
headers and URL rather than assuming direct Supabase URLs. IT handles and cleanup
confirmations also bind installation, management audience, epoch, session and operator
where applicable, so revocation or cutover invalidates pending authority.

Anonymous reads use `{actorUid:null}` only for explicitly public GET/HEAD content in the HTTP bridge. They require `publicRead:true`, a central view-only view grant, and `module` visibility. They create no identity or visit and cannot access trash/history/protected files. Invalid supplied credentials must be rejected by the session bridge, never converted to anonymous context. Modules requiring session context do not accept anonymous reads.

IT cleanup is preview-first: `createPostCleanup(...).preview(itContext, {posts:[uid],versions:[]})`, inspect the signed manifest, then `confirm(itContext, confirmation)`. Soft-delete posts first. Previews expire after five minutes and bind exact actor/revisions/version IDs. Budgeting includes deleted post/version rows, audit insertions and potential file-state writes: default 100, maximum 500. Prune versions first if a cascade would exceed the budget. Respect `cleanupModules`; do not expose host maintenance credentials through a route.


## Scaffold and client binding

Run bun run generate-module articles for a preview, then bun run generate-module articles --apply.
The generator refuses existing IDs,
duplicate routes and unsafe paths; it stages a new directory before renaming it into place. It
creates module.config.ts, client/module.tsx and server/routes.ts from modules/_template. The template is excluded
from discovery; / is a supported route, provided no other module uses it.

The generated definition starts private without posts or central grants. Edit
config/permissions.config.ts explicitly for each allowed role, then run bun run modules:sync.
No wildcard grants are added. Files remain authoritative; removing one preserves stored data.
Registry synchronization is an explicit runtime-privileged write, never a migration or post purge.

A client/module.tsx default export has id and View (ClientModule in client/src/components/common.tsx).
It can use the reusable ContentModule or custom accessible React UI. Client registrations are
bundled only from modules/**/client/module.tsx. Never import module.config.ts, server ingestion,
owner tools or private configuration into that tree. Public contracts use import type. Browser
requests go through client/src/api/client.ts; the server validates sessions and reloads authority.

The supplied news module accepts all five types and opts into public module-visible reads. Its
UI demonstrates immutable signed uploads, inline values, expected-revision conflicts, soft trash,
restore and editor-only history. An admin with a module view grant sees every visibility there;
IT sees everything. View-only/anonymous users remain read-only and never get history/trash access.

## Domain services and explicit server registration

A module can be a store, cart, scanner or dashboard. Omit dataTypes/maximumBytes to use your
own relational model. To opt into posts, supply both nonempty dataTypes and a positive
maximumBytes; the existing news module remains the content example. Post endpoints reject
modules without content support.

Keep trusted backend code in modules/<id>/server/routes.ts and server/service.ts as needed.
Place its schema in db/schema and append migrations in db/migrations. Extend the explicit
migration object inventory, restricted runtime grants and security fixtures for new objects;
never replace existing migrations or grant owner/DDL authority to the serving application.

The generated ServerModule exports id and register(router, runtime). Import it in
modules/server.ts and add it to that explicit list. Its routes mount under /api/modules/<id>;
/posts is reserved for the shared content API. The registrar middleware resolves credentials
and checks cookie CSRF before calling handlers. It audits successful IT requests and
configured ordinary reads/permission denials after the handler. These request traces do not
replace atomic mutation audits inside the service. c.get('session') is trusted server context.
Do not accept actor IDs, roles, storage keys or grants from request bodies as authority.

Inside every domain service transaction, call authorizeModule from core/modules/authority.ts
with actorContext(session), the registry definition and the actual operation's action.
It reloads active account/session state, applies module session restrictions and intersects
role grants/admin subsets/module restrictions. Apply record ownership, event/program scope
and workflow validation in that same transaction. No synthetic post resource is needed.
For mutations use services(c).logger.transaction, write the domain records, then tx.audit
with kind module_mutation and the module/record IDs. An audit failure rolls back the write.
A validation failure or denial rolls back business data; log required denials separately.
IT retains full module grants; ordinary record visibility and actions are developer-owned.

Bind the module's React view through client/module.tsx. It serves both the ordinary page and
the admin/Overwatch domain inspector, so validate every backend operation independently of
visible controls. Browser code may import React/React Router directly. It must not import
module.config.ts, modules/server.ts or backend code. Shared types use import type.

See tests/helpers/domain-module.ts and tests/embedded/modules.test.ts for a relational example
covering private records, IT inspection, narrowed grants, CSRF, revocation and audit rollback.
createApp accepts AppOptions.moduleRoutes explicitly for isolated tests/custom hosts.

### Typed transport inputs and dependencies

The shared `body` helper preserves the output type of a selected closed HTTP schema:

```ts
const input = await body(c, runtime, false, 'post-update');
// expectedRevision is a string; input.input matches PostInput without a route cast.
await services(c).posts.update(actorContext(session), uid, input.expectedRevision, input.input);
```

`HttpInput<K>` and `validateHttpInput` are exported from `core/lib/validate.ts`; adding a
shared HTTP envelope there gives `body` the corresponding return type. Without a schema
kind, `body` returns `unknown`, which a feature must validate before use. Actual byte limits,
JSON encoding/media-type checks and service-level business validation still apply.

Transport helpers accept only the configuration/origin they use (`HttpRuntime`), and built-in
route registration functions declare their own `Pick<Runtime, ...>` dependencies. Feature
services can follow the same approach to keep dependencies explicit. Type narrowing is a
development aid; session checks, transaction-level authorization and atomic audits continue
to enforce access at runtime.
