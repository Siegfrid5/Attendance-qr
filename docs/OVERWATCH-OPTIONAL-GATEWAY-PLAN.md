# Plan: optional gateway for remote Overwatch

Status: repository implementation complete, 2026-11-03. Direct and Cloudflare profile support,
dashboard connection indicators and local regression/build verification are implemented.
Source: `abfac0067f6221b0b029170b3af21e8f9a9a407a`, with the dashboard follow-up in
`bd3ac4d9bf442e0cb795fd08c12f6f4f6ab94068`. The steps below record the agreed scope; actual verification is
recorded in [implementation status](OVERWATCH-IMPLEMENTATION.md).

Scope includes durable profile policy, owner cutovers, composition/session rules, deployment
documentation, dashboard target/profile indicators and local verification. A subsequent
[hosted direct-profile pass](OVERWATCH-HOSTED-VERIFICATION.md) created disposable site/head
projects and a fresh isolated Supabase schema. Cloudflare was not provisioned. No standalone
dashboard package or SDK was added; this plan is the completed repository scope.

## Agreed outcome

Keep three placement modes:

- Local: one Vercel deployment and Supabase, with integrated protected IT access.
- Headless: one Vercel deployment and Supabase, with all application IT access disabled.
- Wireless: a second Vercel deployment for the management head. Both deployments can use
  the same Supabase database, with different restricted database accounts and independent
  session secrets. Only the head receives IT login factors. A second Supabase project is
  not required by this design.

Wireless will support two explicit gateway profiles: `direct` and `cloudflare`. Direct
uses Dovetail's protected IT login without another identity service. Cloudflare adds its
existing independent admission check. Both retain IT password, independent IT secret,
authenticator MFA, session/CSRF protections, database isolation and mandatory audits.

The user selected one protected IT login with session-level auditing for direct access.
Do not add operator accounts, a new identity provider or a synthetic human identifier.
Direct audits identify the IT seat, database source and session, not which human shared
the credentials. Cloudflare retains its verified operator identity binding.

## Acceptance examples

1. A developer can set up direct wireless using two Vercel projects and one Supabase
   database without Cloudflare settings. The public site contains no IT login factors.
2. Direct access permits the IT login screen on the configured head origin; application
   data requires successful IT password/secret/TOTP authentication. Member and guest login
   cannot issue a head session. Missing or bad MFA fails.
3. A Cloudflare-configured head still requires verified gateway admission before shell/API
   access. Missing keys/settings, forged headers or gateway failure cannot fall back to direct.
4. Public and head SQL identities remain distinct. Public credentials cannot read IT
   authentication records, mint private IT sessions or access protected management audits.
   Neither serving identity acquires owner/DDL/role-grant authority.
5. An IT session works only for its installation, active management audience, current epoch
   and selected profile. Head/profile replacement or headless cutover invalidates old
   sessions, file handles, upload attachment authority and cleanup confirmations.
6. Headless preserves ordinary users and stored data while denying application IT access.
   Re-enabling IT does not restore previously revoked authority.

## Implementation order

### 1. Define explicit profiles and safe upgrade rules

Add a closed `gateway: 'direct' | 'cloudflare'` setting for wireless, with a corresponding
explicit head environment input, proposed as `DOVETAIL_OVERWATCH_GATEWAY`. Local/headless
have no gateway profile. The public site does not receive gateway credentials.

Store the authoritative wireless profile in owner-controlled `overwatch_policy`. Head
configuration must match it at startup and request admission. Unknown, missing or mismatched
head profiles fail closed. Do not infer direct access from absent Cloudflare variables.
The new-deployment guide will explicitly select direct; existing Cloudflare deployments
retain Cloudflare protection and receive a documented configuration upgrade step.

Append the next migration (currently 0013), schema snapshot and journal entry. Backfill
existing wireless policy as Cloudflare, preserve installation identity and SQL roles,
and handle the monotonic-policy trigger with a higher epoch and fresh IT login. Preserve
ordinary sessions and their deadlines. Do not edit previously applied migrations.

Affected: `config/overwatch.config.ts`, `core/lib/validate.ts`, `db/schema/index.ts`,
`db/migrations/`, `core/auth/overwatch-policy.ts`, `server/factory.ts`.

### 2. Make gateway admission conditional while retaining the common protections

Use the existing composition/admission hooks. Direct performs the canonical-head-origin
check and then uses the existing IT authentication flow. It needs no Cloudflare JWT,
origin-proof secret or operator reference. Caller-supplied gateway/operator headers cannot
create an identity or select a profile.

Cloudflare retains its signature/issuer/application-audience/expiry verification, independent
origin proof and operator reference. Continue gating shell and API through both hosting
adapters. In both profiles, reject unintended deployment origins/aliases, preserve secure
host-only cookies, pre-auth challenges, CSRF/origin checks, rate limits and TOTP replay defense.
Keep normal/guest issuance disabled on the head. Keep IT routes absent on the public site.

Affected: `server/factory.ts`, `server/runtime.ts`, `server/app.ts`,
`core/auth/cloudflare-access.ts`, both hosting adapters and their immediate callers.

### 3. Separate session auditing from verified human identity

Update session issuance, reads, validation and SQL trigger rules together. Direct head
sessions require a null operator reference; Cloudflare head sessions require the verified
reference and keep the existing operator match. Session authority is still server-assigned
and immutable. Never let request JSON supply installation, audience, epoch or operator claims.

Keep actor/session/source audit attribution in both profiles. Leave the operator reference
empty in direct mode and describe that limitation clearly. Preserve transactional audit
rollback, source stamping and all sensitive service checks, including account operations.

Reuse installation/audience/epoch/session bindings for files and cleanup. The policy epoch
invalidates a previous profile's authority; add no duplicate session-scope fields unless a
concrete test demonstrates they are needed. Preserve checked streaming, delayed-body
rechecks, provider expiry accounting and upload byte limits.

Affected: `core/session/`, `core/logging/`, `core/auth/it-authority.ts`, the existing session
binding SQL routine, `server/middleware/it-files.ts`, upload and cleanup authority checks.

### 4. Extend owner cutovers and document the deployment

Include the selected gateway profile in owner preview/confirmation/apply and policy
validation. A profile change is an explicit owner trust change: advance the epoch, revoke
IT sessions and audit atomically under the existing lock order. Preserve the current
wireless replacement requirement for a new head SQL role and audience, fencing the former
deployment. Environment edits or dashboard requests cannot downgrade the durable profile.

Keep existing operator handover tools. When handing the shared IT credentials to another
person, rotate the password, independent secret, TOTP seed and credential generation through
the existing host-side process. Replacing a head invalidates tokens; it cannot remove a
former operator's knowledge of unchanged credentials.

Update the deployment guide with separate direct and Cloudflare checklists, shared-database
explanations, public/head/owner environment ownership, upgrade and rollback instructions.
Keep the existing Supabase provider-grant audit independent of RLS. Same-project Storage
still requires hosted key-based denial checks before activation.

Expose non-secret installation identity and active gateway profile in session metadata and
the current dashboard so an operator can confirm the target and protection in use. Preserve
the existing response envelope and update generated OpenAPI/response fixtures. Reuse the
current dashboard and owner tools; no SDK, separate dashboard repository or setup framework.

Affected: `scripts/overwatch-mode.ts`, deployment/security/API docs, `.env.example`,
session response schemas/routes, API generator and the existing client auth/dashboard views.

### 5. Prove both profiles and their transitions

Extend existing suites rather than adding a test framework:

- Unit: valid/invalid profile combinations, explicit selection, startup mismatch, missing
  Cloudflare material, canonical origins, metadata and schema drift.
- Shared embedded/real contracts: direct IT login/MFA, session auditing, forbidden caller
  identity fields, cross-site/head/installation rejection, protected SQL records, source
  stamping, audit rollback and unchanged Cloudflare identity binding.
- Real independent connections: direct-to-Cloudflare, Cloudflare-to-direct, headless and
  head-replacement cutovers fence delayed IT writes; revoked authority never revives.
- File/cleanup regressions: profile changes invalidate old handles and confirmations,
  including delayed upload bodies, provider reads and final attachment transactions.
- Browser: actual existing dashboard login, accounts/logs, file operations and cleanup on
  direct head; forbidden ordinary login; session expiry; desktop/mobile target/profile
  presentation. Keep existing local-mode journeys. Exercise Cloudflare through a controlled
  test gateway locally, then require real provider verification for the hosted claim.
- Run the existing CI command pipeline: frozen install, strict TypeScript, API drift,
  production build, Bun/Node staging/hosting/import checks, unit, embedded, required real
  Postgres and browser tests. Publish remote CI results only if actually run.

## Completion and limits

Repository support is complete when both explicit profiles and upgrade/cutover cases pass
the checks above, docs match the code, and direct deployment needs only Vercel + Supabase.
The repository checks and remote CI passed. The subsequent authorized disposable direct
deployment is recorded in [hosted verification](OVERWATCH-HOSTED-VERIFICATION.md), including
its provider error and remaining gates. It is not a production rollout or live Cloudflare
certification.

Direct makes the IT login Internet-reachable and relies on Dovetail's authentication.
Cloudflare provides an additional independent identity barrier and per-operator attribution.
Both share the business database/storage dependency: public-runtime compromise can still
affect business data within its authority. Neither profile recalls downloaded bytes or
automatically repairs corruption. Legacy capability/credential retirement remains an
explicit activation requirement in the existing deployment guide.

Provider references: [Cloudflare JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/),
[Supabase grants and RLS](https://supabase.com/docs/guides/api/securing-your-api).
