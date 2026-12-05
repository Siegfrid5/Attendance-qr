# Dovetail Overwatch: API and security contract

Status: implemented in `abfac0067f6221b0b029170b3af21e8f9a9a407a`, with client fix `bd3ac4d9bf442e0cb795fd08c12f6f4f6ab94068`, 2026-11-03. Local and remote CI cover the mode, session, SQL and checked-capability rules. A disposable direct Vercel + Supabase pair passed [hosted SQL, MFA and browser checks](OVERWATCH-HOSTED-VERIFICATION.md); live Cloudflare and successful provider-key HTTP denial remain unverified. See [deployment requirements](OVERWATCH-DEPLOYMENT.md) and [implementation status](OVERWATCH-IMPLEMENTATION.md). The generated [OpenAPI description](overwatch.openapi.json) uses the shared validators and response fixtures.

## Purpose and trust ownership

Optional gateway support provides explicit direct and Cloudflare wireless profiles. Local
regressions cover migration 0013, profile replacement and revocation. The hosted direct
pass and its remaining provider/gateway gates are recorded separately in
[hosted verification](OVERWATCH-HOSTED-VERIFICATION.md).

We want developers to select where Overwatch operates while retaining one protected IT seat, current module/domain services and a reusable HTTP interface. We must distinguish stolen member credentials, an application-login defect, arbitrary public-process/SQL compromise and owner/provider compromise. Application authorization can address the first two; wireless also aims to contain public-process authority over IT identity and control state. Owner/provider compromise and business data legitimately accessible to the public process remain outside that containment claim.

The developer/host owns code, migrations, mode selection, installation binding, infrastructure, bootstrap, recovery and secret distribution. IT operates application data; it cannot activate its own disabled access or obtain owner SQL. Admin/member/view-only permissions keep their existing service rules.

For wireless, the operator's browser talks to the private head's own API. The private backend reaches the target database/storage using separately provisioned restricted authority. A frontend base URL, request JSON or hidden link never establishes management trust.

## Mode rules

| Mode and runtime | IT login/UI | Existing IT sessions | Shared accounts/posts/files/custom APIs | Host operations |
| --- | --- | --- | --- | --- |
| Headless site | Not registered/discoverable | Denied, including tokens from former heads | Ordinary roles work; every IT actor path is denied | Provision/recover/change mode explicitly |
| Local integrated site | Existing protected flow | Accepted only with current local management binding and epoch | IT retains full module actions, plus existing integrity/workflow rules | Unchanged owner boundary |
| Wireless public site | Not registered/discoverable | All private/local IT authority denied | Ordinary roles work; no IT capability | Restricted serving role only |
| Wireless private head | Private UI and protected IT login | Only this installation's active management audience and epoch | IT operations reuse services; ordinary site sessions are rejected | No owner/DDL/role-administration access |

“Headless” refers to all application IT access, not only a missing dashboard. Disabling IT must not disable ordinary admin/member features, erase the protected seat or alter audit history. “Local” does not impose a localhost restriction. The current demo is local integrated behavior; it is not evidence for these new modes.

## Installation policy and runtime configuration

The durable, owner-controlled policy contains a stable installation identifier, mode, positive monotonic authority epoch, active management audience/runtime binding and wireless gateway profile. Exact table/column names are implementation details. Head configuration explicitly selects direct or Cloudflare and must match owner policy; missing Cloudflare values cannot select direct access. Local/headless have no gateway profile.

Use database-verifiable role authority for public versus management duties. Caller-supplied role names, headers and freely settable SQL session variables cannot establish this boundary. The private gateway's identity must be verified through the chosen trusted ingress mechanism; arbitrary forwarded headers are not operator or client-IP proof.

Headless/public-wireless runtimes do not load IT password factors, TOTP seed or management session secrets. They do not require these inputs at startup. The private head uses distinct private configuration and a separate canonical origin. Actual private URLs, credentials and seed material never appear in public descriptors, assets, logs, examples or repository configuration.

New-mode configuration is explicit and closed. Unknown modes, contradictory origins/duties/audiences, missing policy and unsupported privilege profiles fail closed. A durable policy read failure never enables IT from cached browser/config state. Ordinary-operation failure policy remains governed by existing database availability; no blanket site-availability promise is added.

## Authentication and session rules, preserving current protections

Keep the current IT password, independent login secret, six-digit TOTP/replay protection, credential generation/binding, optional exact normalized IP allowlist and source admission controls. The private login path is defense in depth; it is not an authentication factor. Normal login never issues an IT session.

Private-head issuance is IT-only. Do not register normal account login there, and do not create guest sessions through presentation/public-read resolution. Before IT authentication, allow only the private login/static screen, pre-authentication challenge, protected IT login submission and empty session-status response. Operational APIs and module discovery require the private IT session. Valid ordinary account passwords cannot mint any private-head session; anonymous requests do not create guest/session rows. Cloudflare admission is an additional prerequisite only when that profile is selected.

Opaque database-backed sessions remain sufficient; JWTs are not required. Persist installation/audience binding and the applicable IT authority epoch. These values are selected by trusted server state and verified at issuance and use. They are never accepted as authority in a request body or a custom header. Current account status/role remains authoritative.

IT validation must establish: correct installation, correct active management duty/audience, enabled mode, current epoch, valid unrevoked/unexpired session, actor/account binding, active current IT role and applicable module restrictions. Sensitive transactions repeat the required checks under the cutover serialization protocol. Account administration's independent actor/session loader must participate.

The application must reject a sessionless IT actor in headless or wrong-duty service calls. Owner SQL/recovery uses an explicit owner-authorized path. No HTTP route or custom module may select a “trusted host” bypass by omitting session context.

Wireless browser transport uses a separate host-only Secure/HttpOnly `__Host-` cookie and private-head session/CSRF secret. Never share a parent-domain cookie with the public site. Login uses the existing pre-authentication nonce-cookie challenge and CSRF header; unsafe cookie requests preserve canonical-origin/Fetch Metadata and session-CSRF checks.

Cookie versus header transport stays an explicit per-runtime choice. Reject mixed, duplicate, malformed and wrong-transport credentials. Header clients use bearer tokens and do not forward them to storage origins. Browser token/proof state remains in memory; no seeds, master keys or bearer persistence in bundles/localStorage are introduced. The first browser reference deployment uses cookie mode; additional client transports require their own verified profile.

Both profiles check the canonical head origin and preserve the protected IT login. Direct access makes that login Internet-reachable without an independent identity provider. In the Cloudflare profile, ingress must additionally authenticate the operator and apply the selected operator/device policy; alternate backend origins and preview aliases cannot bypass it. Gateway failure never enables direct access. This follows the separation between resource authorization and network placement described by [NIST SP 800-207](https://csrc.nist.gov/pubs/sp/800/207/final).

## Transaction authority, audit and data limits

At the HTTP boundary use the session bridge. Within domain transactions use fresh `authorizeModule` checks and existing ownership/scope/workflow validation. Retain the account service's mutation-time session/actor recheck. IT's full module actions do not bypass input validation, revisions, protected-seat rules, storage integrity or mandatory audits.

For sensitive IT mutations, hold the agreed policy/cutover lock through authorization, business write and mandatory audit commit. Owner cutover takes the conflicting lock. Use one documented lock order with existing account/storage locks. Do not introduce policy/cutover locks around password work or remote I/O. Current account creation/password changes hash under their existing account-mutation lock; this plan does not silently refactor that behavior. Acquire new policy authority only in the final SQL phase using the reviewed global lock order, recheck after any wait, and measure the existing account-lock effect on cutover latency.

For reads, reject authority invalid at authorization time. Data already delivered cannot be recalled. A read or stream already authorized before cutover requires explicit drain/cancellation semantics; do not claim that a later epoch can retract bytes from a browser.

The public database role must be unable to:
- Read/modify IT authentication fields or turn an ordinary account into IT.
- Insert, read, update or revive private IT sessions, including forged actor/account/role combinations.
- Alter mode/epoch/trust, assume management/owner roles, change grants/RLS or run DDL.
- Read protected management audits or forge their trusted source identity.

Preserve a safe public identity projection where creator/provenance or ordinary domain behavior needs an IT UID/name; protecting authentication fields must not break foreign-key relationships or public IT-authored content. The exact row/column/view/routine design must be proven under real restricted roles.

The management role remains restricted and non-owner. Both runtime classes preserve append-only audit rules. Audit source must be stamped from database/verifiable runtime authority rather than arbitrary public JSON. Direct uses the single IT seat with session/source auditing and a null operator reference; it cannot distinguish humans sharing credentials. Cloudflare keeps the verified operator reference and session binding. Neither profile accepts caller-provided operator identity. Define access and retention for IP/session/operator references.

Public-process compromise can still expose ordinary password hashes, application records or files that its legitimate runtime authority reaches. A private head does not repair business-data corruption automatically. Shared database/provider availability remains a common dependency.

## Mode transitions and capability lifecycle

An owner preview/apply operation binds the installation, observed mode/epoch, desired mode, active audience and gateway profile. Apply atomically changes policy, advances the epoch, revokes IT sessions and appends a mandatory audit. Changed observations/expired confirmation require a fresh preview. Changing an active wireless profile requires a new head role and audience under the existing head-replacement rule.

The policy commit orders transactions: an old-epoch privileged mutation commits before that cutover, or fails after it. Declaring the deployment fully activated additionally requires fencing incompatible processes/broad credentials and draining outstanding capabilities/streams. Re-enabling or rolling back always advances the epoch; old sessions never regain authority.

Old warm deployments must not be able to issue replacement authority. Enforce this through both fresh policy checks and effective database/storage permissions. Management database authority over business records and IT control state must be denied when its mode/audience is inactive, including direct SQL by a former head. Old binaries with broad credentials must be retired; new schema fields alone cannot constrain them. Fence/drain legacy authority that could ignore policy before activation; coordinate nontransactional provider changes as a fail-closed maintenance step. The activation receipt is issued only after these conditions are verified.

Cleanup confirmations bind the installation, management audience, epoch, requesting session, actor, exact selected revisions/versions and expiry. They are opaque and authorize only the reviewed selection. Session revocation or cutover invalidates them. They cannot bypass fresh authorization.

For strict headless revocation, newly issued IT upload/download access uses an authenticated private-head path or another genuinely revocable mechanism. Bind intents/handles to installation/audience/epoch and recheck on redemption and attachment. Preserve byte limits, hashes, immutable objects, reservation accounting, lease fencing and post revision checks.

Legacy provider/local bearer URLs expire independently of sessions. Migration must inventory actual maximum expiry and verify a drain or revocation mechanism before declaring strict cutover complete. Blocking issuance alone is not enough. Already downloaded bytes cannot be recalled. Direct provider staging writes may outlive a session until expiry; attachment must still fail after revocation. The strict profile cannot retain that residual direct-write window and advertise immediate revocation.

Public storage credentials/disk permissions must be reviewed alongside SQL grants. Protect control-plane material and any declared management-only objects from public authority. A broad provider key cannot be called scoped because its variable name differs. Supabase documents that service keys bypass Storage RLS: [Storage access control](https://supabase.com/docs/guides/storage/security/access-control). Unsupported isolation/revocation profiles remain unavailable for wireless support rather than silently degrading its contract.

## Current baseline: HTTP surface

These operations already exist. Preserve names and working wire behavior while implementing explicit contract changes.

| Family | Current operations | Current authorization/shape |
| --- | --- | --- |
| Session/auth | GET `/api/auth/csrf`, GET `/api/auth/session`, POST `/api/auth/login`, POST `<private IT loginPath>/session`, POST `/api/auth/logout`, POST `/api/auth/logout-all` | Explicit transport; normal versus protected IT login |
| Public presentation | GET `/api/modules`, GET `/api/ui/page?path=...` | Permitted module descriptors or matched screen descriptor |
| Accounts | GET/POST `/api/accounts`; GET/PATCH/DELETE `/api/accounts/:uid` | Fresh account/delegation/protected-seat rules; list supports includeDeleted=true |
| Shared posts | GET/POST `/api/modules/:module/posts`; GET/PATCH/DELETE `/api/posts/:uid`; POST `/api/posts/:uid/restore` | Authorized pagination and ownership/visibility; mutation revisions |
| History/downloads | GET `/api/posts/:uid/versions`; POST `/api/posts/:uid/versions/:version/restore`; GET current/history `/download` paths | History requires current view+update authority; download currently returns a capability URL |
| Uploads | POST `/api/uploads/prepare`; POST `/api/uploads/:id/complete` | Prepared intent, provider capability, verification and fresh attachment checks |
| Overwatch | GET `/api/overwatch/modules`, `/logs`, `/storage`, `/cleanup`; POST `/api/overwatch/cleanup/preview`, `/confirm` | Current active IT authority; storage reporting is API-only in the current UI |
| IT file proxy | GET/PUT `/api/overwatch/files?cap=...` | Current IT session plus scoped signed handle; same-origin transport, upload byte ceiling and fresh stream/attachment checks |
| Custom domains | Explicit handlers under `/api/modules/<id>` | Trusted registration, session boundary, transactional domain authorization and audits |

History download's full path is `/api/posts/:uid/versions/:version/download`; current download is `/api/posts/:uid/download`. No general raw SQL, schema, recovery, secret rotation or unrestricted export/import API is added.

For wireless, these shared operations run on the private head under IT authority; ordinary site sessions do not become private sessions. Custom domain routes/views require target-compatible trusted code. Metadata JSON describes navigation/actions/content types, not arbitrary business tables.

## Supported wire shapes and compatibility

Success uses `{data: ...}`; failure uses `{error:{code,message,reason?,expectedRevision?,actualRevision?,requestId?}}`. Preserve sanitized errors and private/no-store responses. Create-account/post/upload-prepare operations return 201; ordinary successful JSON operations return 200.

The initial supported contract retains these payloads:

- Login: `{username,password,secret?,totp?}`; protected IT requires the latter factors. Session response: `{actor,csrfToken,idleExpiresAt?,absoluteExpiresAt?}`, with `token` returned only by header-mode login. Logged-out session is `{actor:null,csrfToken:null}`; logout is `{loggedOut:true}`.
- Account creation: `{username,password,role,subset?,status?}`; PATCH is a nonempty partial update. These are target account fields, not claims about the requesting actor. Public output omits password hash, IT credential binding/generation and TOTP state.
- Post input: `{dataType,data?,visibility,uploadId?}`. Types: integer/string/image/pdf/office-file. Visibility: owner/members/module. Inline values use data; binary values use a verified uploadId and omit data.
- Post PATCH: `{expectedRevision,input}`. Delete, restore and history-restore: `{expectedRevision}`. Revisions/version identifiers are positive decimal strings; never JavaScript numbers.
- Upload preparation: `{module,input,targetUid?,expectedRevision?}` returns `{id,capability,reservedBytes}`. Capability has url/expiresAt/method/headers. Completion accepts `{mime?}`. Only capability-specified method/headers go to the upload target.
- Cleanup preview: `{selection:{posts?:uid[],versions?:id[]},batch?}`, default row budget 100, maximum 500. Response: `{manifest,confirmation}`; confirm accepts `{confirmation}` and returns removed post/version counts. Previews expire after five minutes; posts must already be soft-deleted. SQL removal and audit commit together; physical file removal remains host maintenance.

Post listing accepts offset (nonnegative safe integer), limit (1–100; default 50) and includeDeleted=true, returning `{posts,total}` after authorization. Logs accept limit 1–100, an optional positive-decimal before cursor and exact module filter. Storage reports chargedBytes/unreconciled/pending/failed as decimal strings. Zero-valued counts and positive revision identifiers have different schemas. Treat UIDs/storage locators as opaque values, never authority.

Current timestamps are not uniformly serialized: public accounts serialize dates as ISO JSON, while some post fields come from PostgreSQL text. First document that truthfully. Any normalization to a single timestamp format is an explicit compatibility change with fixtures, not an assumption in an SDK.

Shared post/upload/cleanup mutation schemas are closed and validated at the HTTP boundary;
login also rejects fields outside username/password/secret/totp. Account inputs retain their
own validation. Do not infer every custom endpoint's behavior from these shared schemas.
Preserve actual JSON/UTF-8 byte limits and content-type checks.

IT login/session responses include non-secret installationId, audience, gatewayProfile and
contractVersion fields so clients can verify the target and supported major. gatewayProfile
is null for integrated local sessions, or direct/cloudflare for wireless; contractVersion
is `1.0`. These values are descriptive; the server never trusts a client to echo them as
authority. The current dashboard validates and displays the installation/profile/audience,
and clears them on expiry/logout.

The checked-in [OpenAPI description](overwatch.openapi.json) is generated from shared
validators/response fixtures with `bun run api:generate`; `bun run api:check` enforces drift
in CI. Auth/channel rules are documented here as well as in schemas. OpenAPI describes
the HTTP interface; it does not enforce it: [OpenAPI specification](https://spec.openapis.org/oas/latest.html).
Version the contract artifact, test implementation compatibility and define deprecation
before introducing a breaking change. No speculative route aliases or SDK are supplied.

## Failures and client behavior

Current status categories include 400 validation, 401 credentials/session, 403 authorization/CSRF, 404 missing target, 409 conflict/quota, 413 body size, 415 content type, 429 admission, 503 temporary capacity and sanitized 500 with a reference. Rate/capacity responses use Retry-After where provided. Stable code/reason values must be inventoried from implementation in the OpenAPI fixtures rather than invented by documentation.

Mode behavior:
- Unregistered private IT UI/login/Overwatch routes on a disabled or wrong-duty runtime return 404.
- A supplied revoked, wrong-installation/audience or stale-epoch session is rejected as unauthenticated on shared routes, not downgraded to anonymous.
- A valid actor lacking an operation's permission receives the existing authorization failure.
- Unavailable policy/required identity checks fail closed with a sanitized availability failure; no public fallback or secret diagnostic detail is returned.

There is no current general idempotency-key contract. Clients must not blindly retry mutations after network loss: the write may already have committed. Use expected revisions and explicit read/reconciliation workflows; design idempotency only for concrete future needs. Signed cleanup confirmation is not a general retry mechanism.

## Acceptance cases

These are contract requirements. Passing local/CI cases and the narrower hosted pass are
recorded in [implementation status](OVERWATCH-IMPLEMENTATION.md) and
[hosted verification](OVERWATCH-HOSTED-VERIFICATION.md); this list alone is not evidence
that every provider or deployment configuration passed.

| ID | Trigger | Required result |
| --- | --- | --- |
| MODE-01 | Headless site starts without IT factors | Ordinary site works; no IT login/UI/discovery; all IT application paths deny |
| MODE-02 | Old IT session used on accounts/posts/history/upload/cleanup/custom route after headless | Denied, including sessionless application-service IT calls; no business write |
| MODE-03 | New IT login/session issuance attempted by a stale warm instance | Policy and effective role authority reject it |
| AUTH-01 | Member/admin/guest or forged role/actor/audience JSON sent to private head | Cannot obtain IT authority |
| AUTH-02 | Private IT token sent to public runtime or another installation | Unauthenticated; no anonymous fallback |
| AUTH-03 | Wrong/replayed TOTP, retired binding/generation, invalid independent gate | Existing generic rejection/replay/rate-bookkeeping protections preserved |
| AUTH-04 | Valid ordinary credentials or anonymous discovery/public-read request on private head | Normal login unavailable; no ordinary/guest session issued; operational data requires IT |
| HTTP-01 | Mixed/duplicate credentials, wrong Origin, missing CSRF or malformed/oversized JSON | Existing transport/input rejection; no mutation |
| TX-01 | Pause body after HTTP auth, cut over/revoke, resume | Mutation-time authority check rejects; no success mutation audit |
| TX-02 | IT write races with owner cutover | Serialized ordering: write commits before cutover or aborts under new policy |
| TX-03 | Mandatory audit insertion fails | Issuance/write/cutover business state rolls back |
| DB-01 | Direct public SQL reads IT auth state or forges IT session | Denied under actual public role, including inherited/function/column authority |
| DB-02 | Public SQL changes policy, assumes private/owner role or forges private audit source | Denied; ordinary account/post paths still work |
| FILE-01 | Redeem pre-cutover IT handle/cleanup confirmation after epoch change or session revocation | Denied; pending upload cannot attach |
| FILE-02 | Legacy provider capability spans cutover | Verified drain/revocation before strict activation receipt; residual windows never called immediate revocation |
| FILE-03 | Public storage credentials used on declared management-only material | Denied under real provider/disk permissions |
| LOCAL-01 | Explicit local deployment uses existing browser workflows | Protected login, accounts/posts/history/logs/reviewed cleanup work |
| OWNER-01 | Headless owner performs reviewed recovery or mode activation | Works through owner tools; no HTTP recovery/backdoor added |
| BOOT-01 | Fresh headless installation provisions first admin | Owner-only preview/apply preserves creator provenance without enabling application IT |
| EDGE-01 | Private gateway bypass via backend origin/preview alias/forged headers | Rejected; gateway outage cannot enable public IT |
| CONTRACT-01 | Actual requests/responses checked against supported schemas | Documented fields/statuses/revisions/decimal strings match; no secret disclosure |
| UPGRADE-01 | Disable/re-enable or rollback using new epoch | Prior sessions/capabilities never revive; IT identity/history preserved |

Keep existing security regressions and real Postgres/browser CI required. Deployment/provider gates additionally require an authorized rehearsal; local fixtures alone cannot prove private ingress or cloud key scope.

## Decisions still requiring operator/provider evidence

Direct and Cloudflare are implemented and tested wireless options; fresh-headless owner provisioning is implemented. The hosted direct fixture passed actual SQL isolation and IT MFA/browser checks. Its Data API probe returned HTTP 503/PGRST002, not intentional denial. Successful provider-key HTTP denial, hosted wireless file operations, legacy capability drain and operational budgets still require provider rehearsal; Cloudflare additionally needs real operator/device and forwarding checks. Supabase secret keys bypass RLS, so application object grants are revoked and wireless startup audits provider exposure independently. Each remaining gate blocks its affected cloud-isolation claim.

Repository implementation is described in [OVERWATCH-IMPLEMENTATION.md](OVERWATCH-IMPLEMENTATION.md), with deployment-specific evidence in [hosted verification](OVERWATCH-HOSTED-VERIFICATION.md). No SDK, standalone dashboard package or automatic infrastructure provisioning is included.
