# Hosted Overwatch verification — 2026-11-03

Direct wireless Overwatch was deployed and verified on a fresh disposable Vercel + Supabase
fixture. This is an acceptance deployment, not a rollout to the existing application.
Cloudflare was not configured; the selected gateway profile is explicitly `direct`.

## Revision and remote CI

Implementation commit `abfac0067f6221b0b029170b3af21e8f9a9a407a` passed
[GitHub Actions](https://github.com/Siegfrid5/Dovetail/actions/runs/41511643113).
Live browser inspection then found a pre-login error remaining after successful sign-in.
Client fix `bd3ac4d9bf442e0cb795fd08c12f6f4f6ab94068` passed the
[final code CI run](https://github.com/Siegfrid5/Dovetail/actions/runs/41514625587) and was
redeployed to both targets. The feature branch is `codex/fix-overwatch-auth-boundaries`;
this record does not imply a merge or release tag.

Required CI passed: **184 unit, 62 embedded PostgreSQL, 81 real PostgreSQL and 9 Chromium
browser tests**, with real-database skips forbidden. Strict types, OpenAPI drift, frozen
installation, production/Vercel builds, Bun/Node staging, emitted JavaScript/Argon2 and
production import checks passed. Both remote profiles have local HTTPS browser coverage;
Cloudflare tests use controlled signing keys and forwarding, not a live Access application.

## Hosted resources

- [Public site](https://dovetail-overwatch-site-abfac00.vercel.app), final deployment
  `dpl_HfQx2G1T19uTWKJ75ge8Z1FMMDYD`.
- [Direct head](https://dovetail-overwatch-head-abfac00.vercel.app), final deployment
  `dpl_5AL7TcMbZ2R5nU2sGwysJG4dEbDz`. Its protected login path is kept private.
- Existing disposable Supabase project `kibwubxqbiciflunmfvd`, PostgreSQL 17.11 over TLS.
- Fresh schema `dovetail_preview_83980be3e63ec25ce0314e11`, migrations 0000–0013;
  fresh private bucket `dovetail-preview-83980be3e63ec25ce0314e11`.

Both Vercel projects use the Bun runtime configuration and the final reviewed source.
Separate restricted site/head SQL logins and session secrets access the same database.
Only the head receives IT factors. Owner credentials were not uploaded; the fixture owner
was restored to NOLOGIN/NOCREATEROLE after its authorized provisioning/cutover operation.
The original application's `public` schema/data fingerprint was unchanged. Older Bun/Node
preview projects and their historical fixtures were not upgraded or retired.

## Observed results

- Catalog/object-grant audit and actual restricted SQL identities passed: the site cannot
  read protected IT records; the head can reach the single IT seat.
- Public-site Overwatch logs route returned 404; anonymous head logs returned 401.
  Protected password + independent secret + TOTP login succeeded on the canonical head.
- Session installation, management audience and gateway profile matched the owner policy.
  Authenticated logs/accounts returned 200; logout succeeded.
- Real Chromium completed IT MFA, connection-panel and audit-log UI inspection, sign-out,
  and desktop/mobile layout checks. The redeployed client cleared the stale sign-in alert.
- The noncanonical generated head URL required Vercel authentication. This observation
  does not certify every custom-domain/alias or Cloudflare forwarding configuration.

The SQL/API pass used the initial implementation deployment; the final change affects only
client sign-in state. Browser verification was repeated on the final deployment. Credentials,
private login paths, cookies, provider output and screenshots remain in ignored operator
receipts; none belong in this document or Git.

## Limits and remaining gates

The Supabase Data API probe returned **HTTP 503/PGRST002**. This is a provider error, not
proof of intentional access denial or confirmation that the API is disabled. Direct SQL
and independent object-grant checks passed; provider configuration and successful key-based
HTTP denial still need verification. No provider setting was changed to resolve that error.

This run did not newly verify hosted wireless file upload/download, legacy capability drain,
an existing hosted wireless upgrade, live profile replacement, Cloudflare operator/device
checks, Node deployment, backup restoration or performance budgets. Node compatibility and
profile/file/cutover regressions passed in local/CI fixtures; earlier integrated Bun/Node
Storage and recovery evidence remains [historical](PREVIEW-ACCEPTANCE.md).

Use the [deployment guide](OVERWATCH-DEPLOYMENT.md) for owner operations, credentials and
activation gates, and the [API/security contract](OVERWATCH-API-SECURITY.md) for invariants.
