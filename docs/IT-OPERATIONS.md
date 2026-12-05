# IT bootstrap, recovery and handover

Code and owner SQL have highest authority. IT provides tailored application data administration;
admins and lower roles receive developer constraints. SQL triggers and owner-command guards are
reviewable defaults, not an attempt to remove the developer's database authority. There is no web
bootstrap, password recovery, SQL console or schema editor.

## Placement and access

The [deployment guide](OVERWATCH-DEPLOYMENT.md) defines owner-controlled modes and cutovers.
`local` runs the protected dashboard with the site; it is not restricted to localhost.
`headless` disables every application IT path and session while retaining the IT identity,
creator references and audits. `wireless` uses a separate management deployment and SQL login
against the same installation; the public site must contain no IT factors. Ordinary site
credentials cannot sign into the head. The head still requires IT password, independent
secret and TOTP. Its `direct` profile has no external operator login; `cloudflare` additionally
requires verified Access admission and origin proof, without fallback to direct.

Sessions are bound to the installation, active management audience, gateway profile and
authority epoch. Disabling or replacing a head revokes prior IT authority. Profile/head
replacement needs a new SQL role and audience; rollback advances the epoch again. The
dashboard's connection panel displays server-selected authority and cannot grant access.
Direct audits identify the single seat/session/source, not a person sharing the credentials.
Use full handover below to retire a previous operator's known factors.

## Private inputs and initial bootstrap

Use a protected host with the direct object-owner connection, the selected DOVETAIL_DATABASE_SCHEMA
(default public), current checked-in migration ledger and private environment inputs. Run owner
probe/check first as documented in DATABASE.md. Serving functions receive runtime credentials only.
Never place passwords, seeds or login secrets in command arguments, shell histories or command output.

Supply IT_BOOTSTRAP_USERNAME, IT_BOOTSTRAP_PASSWORD, IT_LOGIN_PATH, IT_LOGIN_SECRET,
IT_TOTP_SECRET and IT_CREDENTIAL_GENERATION (default 1) privately. Login secrets are canonical
base64url 32-byte random values; TOTP seeds are private base32 with at least 20 random bytes.
Preview `bun run bootstrap`, then `bun run bootstrap --apply`. It requires an empty
account table and current owner schema, creates one IT UID and its binding, allocates once and audits
atomically. Never reset counters or overwrite a seat to recover it.

This is the integrated/local bootstrap. For a fresh headless installation, migrate and
select headless policy first, then use host-only ADMIN_BOOTSTRAP_USERNAME/PASSWORD with
`bun run overwatch bootstrap-admin`; review and repeat with `--apply --confirm=PREVIEW_TOKEN`.
It creates the first admin and a dormant random-credential IT provenance seat, with no IT
session. Both bootstrap paths refuse existing accounts. See the deployment guide before
provisioning or activating wireless authority.

Enroll the seed manually on a trusted authenticator: SHA-1, six digits, 30-second steps. Check a fresh
code against the staged seed before any cutover. The application accepts +/-1 step and records the
accepted database-time step to reject replay. Never serve a seed/QR from a browser endpoint. Store
recovery material privately according to the website owner's policy; the framework does not manage
provider environment variables or replace a password manager.

## Preview and apply

All three commands require --uid=REVIEWED_IT_UID and --generation=EXPECTED_GENERATION. They verify
owner authority, exact current ledger and one IT seat, then observe it under the account-mutation lock.
Preview returns only the public target/operation, generations, MFA-change flag and an opaque confirmation.
Apply repeats both flags plus --apply --confirm=PREVIEW_CONFIRMATION. Do not edit inputs between
preview/apply. The confirmation binds observed account state, latest recovery audit and public intent;
it is not a stored verifier of a proposed replacement password. Account changes, revocations and a
mandatory audit commit together. Changed state or a reused confirmation requires a new preview.

Examples (placeholders are not credentials):

```sh
bun run reset-it --uid=REVIEWED_IT_UID --generation=1
bun run reset-it --uid=REVIEWED_IT_UID --generation=1 --apply --confirm=PREVIEW_CONFIRMATION
bun run rotate-it-secret --uid=REVIEWED_IT_UID --generation=1
bun run transfer-it --uid=REVIEWED_IT_UID --generation=1
```

- **reset-it:** unlock and revoke all IT sessions. Optional IT_NEXT_PASSWORD replaces the password.
  UID, provenance, counters, generation/binding and TOTP replay state are preserved. Do not set
  replacement username/secret/seed for reset. A consumed request-rate window is separate from account
  lockout and can still require waiting for its existing expiry; reset does not silently erase limits.
- **rotate-it-secret:** supply the current IT_LOGIN_SECRET/IT_TOTP_SECRET/generation and a distinct
  IT_NEXT_LOGIN_SECRET. IT_NEXT_TOTP_SECRET optionally rotates MFA; omitting it preserves the seed and
  replay state. Password is unchanged. The new generation is exactly previous+1; sessions are revoked.
- **transfer-it:** supply IT_NEXT_USERNAME, IT_NEXT_PASSWORD, IT_NEXT_LOGIN_SECRET and
  IT_NEXT_TOTP_SECRET. Supply known current factors as well so the tool can reject their reuse.
  Owner recovery can operate when old factors have been lost; in that case the operator must ensure
  replacement factors are newly generated. Password reuse is checked against its stored hash.
  UID/provenance/posts/history/counters remain; lockout and MFA replay are reset, sessions revoked,
  generation advanced and replacement binding installed. Username uniqueness remains case-insensitive.

Passwords are hashed before the final mutation lock. Concurrent changes are rechecked under that lock.
Secrets and generation/binding fields never enter public account responses. Clear IT_NEXT_* inputs
after use. Retention keeps mandatory recovery audit events indefinitely.

## Coordinated generation cutover

Existing upgraded IT seats start at generation 1 with no binding, preserving existing sign-in until
the first reviewed rotation. Bootstrap/demo seats bind immediately. The binding is a domain-separated
SHA-256 digest of generation, login secret and seed; it is non-secret state, not an extra secret store.
A generation-aware login verifies it in the final authoritative transaction. Wrong-generation or
wrong-binding instances reject generically without incrementing IT lockout failures.

1. Ensure all serving instances run generation-aware Phase 6 code. Retire incompatible rollback images.
2. Stage newly generated private environment values and enroll/verify the replacement authenticator
   out of band. Keep the current values available for an explicitly reviewed recovery.
3. Preview the owner command at the current generation. Review UID, operation, next generation and
   whether MFA changes. Check account/table/ledger identity; never choose a target from an untrusted URL.
4. Apply with the exact confirmation. Database cutover immediately revokes IT sessions and retires
   old factors for generation-aware instances.
5. Manually activate IT_LOGIN_SECRET, IT_TOTP_SECRET and IT_CREDENTIAL_GENERATION on every
   active management deployment (integrated local site or wireless head). Keep these factors
   absent from headless and wireless public sites.
   The framework never edits Vercel/Supabase secrets. Stale instances fail closed during this interval;
   ordinary user login remains unaffected. A brief IT sign-in outage is the deliberate tradeoff.
6. Sign in with fresh replacement credentials/code on every active management deployment; test old credentials
   are rejected, inspect the mandatory audit, then retire old private material and old deployments.

An application rollback cannot safely undo a generation cutover. Never redeploy pre-Phase-6 auth after
rotation. Lost staged material requires another owner-reviewed cutover, not bypassing the gate in HTTP.

## Deliberate owner SQL inspection and repair

Connect directly as the actual Dovetail object owner. The application's restricted login is not the
owner. Hosted providers still control platform superuser actions; use reviewed owner provisioning
instead of creating roles the project owner cannot later administer. No new roles are created here.

Read-only inspection (substitute the reviewed application schema for public):

```sql
BEGIN READ ONLY;
SELECT current_user, current_schema(), current_setting('server_version');
SELECT uid,username,status,failed_attempts,locked_until,it_credential_generation,
       it_credential_binding IS NOT NULL AS credentials_bound,last_totp_step
FROM public.accounts WHERE role='IT';
SELECT actor_uid,action,target_uid,outcome,timestamp FROM public.logs
WHERE action IN ('it_reset','it_rotate','it_transfer','owner_it_unlock','owner_it_generation_repair')
ORDER BY id DESC LIMIT 20;
ROLLBACK;
```

For an emergency owner unlock, first preview the seat above. Replace REVIEWED_IT_UID and EXPECTED_N
below, review the affected row counts, and choose COMMIT only after all checks pass. This is explicit
SQL authority, not a runtime bypass; all commands execute in one bounded transaction.

```sql
BEGIN;
SET LOCAL search_path=public;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='5s';
SELECT pg_advisory_xact_lock(hashtext(current_schema()),hashtext('dovetail account mutations'));
DO $$
DECLARE target text := 'REVIEWED_IT_UID'; expected bigint := EXPECTED_N; count_rows integer;
BEGIN
  PERFORM 1 FROM accounts WHERE role='IT' AND uid=target AND it_credential_generation=expected FOR UPDATE;
  IF NOT FOUND OR (SELECT count(*) FROM accounts WHERE role='IT')<>1 THEN
    RAISE EXCEPTION 'Unexpected IT seat/generation; inspect again';
  END IF;
  UPDATE accounts SET failed_attempts=0,locked_until=NULL WHERE uid=target;
  GET DIAGNOSTICS count_rows=ROW_COUNT;
  IF count_rows<>1 THEN RAISE EXCEPTION 'Unexpected target count'; END IF;
  UPDATE sessions SET revoked_at=clock_timestamp() WHERE account_uid=target AND revoked_at IS NULL;
  INSERT INTO logs(actor_uid,action,module,target_uid,outcome,event_class,event_kind)
  VALUES(target,'owner_it_unlock','accounts',target,'success','mandatory','maintenance');
END $$;
-- Inspect within this transaction; choose exactly one:
ROLLBACK; -- Replace with COMMIT only after review.
```

For deliberate **generation repair**, use the same locked transaction and guarded UID/expected-generation
check. Compute the replacement binding offline with `credentialBinding` from
core/auth/it-credentials.ts using privately supplied replacement factors and the chosen NEW_N. Then
replace the account UPDATE above with the reviewed statement below, reset replay state only when
changing the seed, and change the audit action to owner_it_generation_repair:

```sql
UPDATE accounts SET it_credential_generation=NEW_N,
  it_credential_binding='REVIEWED_OFFLINE_64_HEX_BINDING',
  failed_attempts=0,locked_until=NULL,
  last_totp_step=CASE WHEN ROTATED_MFA_BOOLEAN THEN NULL ELSE last_totp_step END
WHERE uid=target AND it_credential_generation=expected;
```

Keep all serving code generation-aware, revoke sessions and audit within that transaction, then activate
matching environment values manually. Do not blindly set binding to NULL or roll the generation back:
that can re-enable legacy factors. SQL owners may deliberately change code/constraints when needed;
record the review, backup and audit rather than treating an application guard as an owner lockout.
On any mismatch or error ROLLBACK; timeouts/failed audit automatically abort the transaction.

## Local demo

Privately configure DEMO_IT/ADMIN/MEMBER/VIEW_USERNAME and corresponding _PASSWORD inputs plus IT
factors/generation. The CLI requires NODE_ENV other than production, a loopback DATABASE_URL_DIRECT,
current empty application data, unused counters and --isolated. Module registry metadata may already be synchronized. Preview `bun run seed:demo --isolated`; apply only after
review with --apply. Exactly four accounts/counters/audits commit atomically or all roll back. No
public credentials, web seed, overwrite or automatic invocation exists. Never run it on Supabase.

The demo endpoint guard checks the URI hostname. A loopback tunnel can still point elsewhere;
operators must use a dedicated local/isolated database, never a tunnel into production.

## Disposable deployment rehearsal

Use `bun run preview:rehearsal` from the owner checkout for a receipt-bound exercise of the existing protected Bun/Node projects. See [the acceptance sequence](PREVIEW-ACCEPTANCE.md#reusable-cleanup-and-cutover-rehearsal) for commands and manual checkpoints. The wrapper uses recoverIt; it does not replace the account lock, generation gate, session revocation or atomic maintenance audit.

Run secret-only rotation first, then full handover after both deployed runtimes verify. The operator manually updates Production environment values and redeploys each staged project after the database cutover. Keep the hidden path and global session secret stable. Expect a brief IT-only outage while stale instances fail closed; ordinary sign-in remains available. Do not roll generations backward to avoid that interval.

Per-generation private archives support review/recovery; the current private account record follows confirmed database state, while the public journal separately tracks each deployment's activation. Never upload an archive or owner URL to a function. Raw session cookies and protection tokens stay in memory; missing evidence after interruption remains explicitly incomplete. Rate-aware pauses consume no login attempts and must not be worked around by resetting windows. No deployment-secret management is added to the IT dashboard.


A long manual redeployment interval can contain legitimate guest issuance. Preserve failed rehearsal evidence and inspect per-counter/session history before interpreting a whole-counter mismatch as a recovery defect. Never reset a counter or silently replace its baseline; a fresh verification baseline and another authentication run require explicit review. Keep each cutover's atomic account/post allocation checks and rate limits intact.


The disposable rehearsal has now verified both manual rounds on protected Bun and Node deployments: secret rotation to generation 2, then same-UID username/password/secret/MFA handover to generation 3. See the acceptance report for exact IDs and archived failure/baseline evidence. The operator updated only the named Production variables and redeployed through Vercel; tooling verified around those manual steps. Each target uses a three-attempt login group, so natural-window pauses are expected. Marker cleanup follows both-target verification and a fresh single-login budget check. Never erase rate windows to accelerate this runbook.

On the verification fixture, legitimate guest issuance during each manual deployment interval changed the guest counter while IT/account/post state stayed intact. The original comparisons were preserved and new pre-test baselines separately documented under the reviewed procedure; no counter or application assertion was reset. Keep fixtures quiet where practical and investigate the exact recorded allocations before considering a new baseline. File cleanup after actual capability expiry deleted three intents and released their charges while preserving lifecycle/audit rows; periodic maintenance remains an external host responsibility, with no scheduler installed by the rehearsal.
