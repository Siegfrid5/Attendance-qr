# Overwatch deployment support

Local, headless and wireless runtime support is implemented in this checkout, with explicit
`direct` and `cloudflare` wireless profiles. Local database, browser and build verification
is recorded in [implementation status](OVERWATCH-IMPLEMENTATION.md). A disposable direct
site/head pair has passed [hosted verification](OVERWATCH-HOSTED-VERIFICATION.md). Live
Cloudflare admission, provider-key HTTP denial and the remaining operational gates below
are not certified by that deployment.

## Modes and boundaries

- **Local**: existing integrated protected IT login/dashboard. This describes placement,
  not a localhost restriction. The site role can reach IT state in this mode.
- **Headless**: all application IT authority is disabled. IT routes are unregistered;
  fresh sessions, old tokens and sessionless IT service calls are denied. Ordinary users
  continue working. IT identity, creator references and audit history remain.
- **Wireless**: public site and private head run compatible trusted code in separate
  deployments. Public SQL cannot access IT credentials, private sessions or protected IT
  audits. The head issues IT-only sessions with independent IT MFA. The explicit direct
  profile needs only Vercel + Supabase; Cloudflare is an optional additional admission layer.
  Its restricted SQL role has no owner/DDL/role administration authority.

Public runtime compromise still exposes ordinary password hashes, business records and
shared files within its authority. Overwatch cannot repair corruption automatically or
survive a shared database outage independently. It is an authenticated management app,
not an undocumented backdoor. Owner/provider compromise remains outside this boundary.

## Upgrade before serving

Follow the authorized backup/maintenance process in [DATABASE.md](DATABASE.md). Keep
DATABASE_URL_DIRECT and owner secrets host-side, never on serving deployments.

```sh
bun run db:migrate
bun run db:admin grant-runtime
bun run db:admin check
bun run overwatch inspect
```

Migrations 0009–0012 add installation policy, server-assigned session bindings, SQL role
isolation, audit provenance and IT upload bindings. Legacy IT sessions are revoked; ordinary
sessions retain their deadlines and receive the site binding. Old IT upload intents cannot
attach under the new model. Startup checks policy and actual SQL duty; requests recheck
mode/target, and domain services/SQL policies enforce authority independently.

Migration 0013 adds the owner-controlled gateway profile. Existing wireless installations
retain Cloudflare protection, advance their authority epoch and require fresh IT login;
ordinary sessions retain their deadlines. Local/headless have no gateway profile. Configure
the head explicitly after upgrading; missing Cloudflare settings never select direct access.
Local upgrade tests verify this behavior in disposable databases. The hosted direct fixture
was created fresh through 0013; upgrading an existing hosted wireless installation was not
rehearsed. The original application database was unchanged.

## Owner preview and apply

Generate a private canonical 32-byte base64url OVERWATCH_OWNER_SECRET in the host-only
environment. Inspect the installation UUID/current epoch, then preview the exact destination:

```sh
bun run overwatch mode --installation=INSTALLATION_UUID --epoch=CURRENT_EPOCH --mode=headless
```

Review the output, then repeat the same arguments with `--apply --confirm=PREVIEW_TOKEN`.
Confirmations expire after five minutes and bind observed policy and destination. Changed
or replayed previews fail. Re-enabling local uses `--mode=local` and the current epoch.

Apply takes the account lock then exclusive IT authority lock, advances the epoch, revokes
IT sessions and commits a mandatory owner audit atomically. IT transactions hold the shared
lock through commit; SQL policies fence direct old-head writes after a real lock wait.
Existing account/password work can delay cutover. Rollback is another higher-epoch cutover.

The result confirms the SQL change only. Before declaring activation complete, retire
incompatible binaries/deployments, fence broad legacy credentials and drain/revoke old
provider capabilities. Supabase legacy upload tokens can last two hours independently of
sessions. Already delivered bytes cannot be recalled; active provider operations may finish.

For a fresh empty headless installation, first migrate and cut over the empty database.
Set host-only ADMIN_BOOTSTRAP_USERNAME/PASSWORD, then run `bun run overwatch bootstrap-admin`.
Review and repeat with `--apply --confirm=PREVIEW_TOKEN`. This atomically creates the first
admin and a random-credential dormant IT provenance record with no IT session. Existing
accounts are refused. Remove bootstrap variables afterward.

## Wireless SQL and Vercel

Set host-only DATABASE_HEAD_PASSWORD and provision a new restricted head login:

```sh
bun run overwatch provision-head --role=dovetail_private_head
```

Existing roles are refused. Reviewed grants exclude owner/DDL/bypass-RLS and role
inheritance/assumption privileges. Public duty remains `dovetail_runtime`. Generate a
non-secret management audience UUID, then preview/apply using `--mode=wireless
--role=dovetail_private_head --audience=AUDIENCE_UUID --gateway=direct` plus installation/current
epoch. Use `--gateway=cloudflare` for the additional gateway. The selected profile is part
of the owner confirmation. When replacing a head or changing an active wireless profile,
provision both a new role and a new audience;
reusing either is refused so the former role loses its SQL authority. Freeze incompatible
deployments during handover. Deploy the same reviewed revision and compatible module views
through the existing Vercel staging/build workflow:

- Public site: DOVETAIL_OVERWATCH_MODE=wireless, DOVETAIL_RUNTIME_DUTY=site,
  DOVETAIL_INSTALLATION_ID, restricted site DATABASE_URL and its own SESSION_SECRET.
  Remove IT_LOGIN_SECRET, IT_TOTP_SECRET, IT_LOGIN_PATH and IT_CREDENTIAL_GENERATION.
- Private head: mode=wireless, duty=head, same installation pin, DOVETAIL_MANAGEMENT_AUDIENCE,
  head-role DATABASE_URL, independent SESSION_SECRET and existing IT factors/generation.
  Set DOVETAIL_OVERWATCH_GATEWAY=direct or cloudflare to match owner policy. This selection
  is required only on the head; local/headless/public deployments do not select a gateway.
  APP_ORIGIN is its exact HTTPS origin. Default browser transport uses the host-only
  Secure HttpOnly `__Host-dovetail_overwatch` cookie. Normal and guest issuance is disabled.
- Headless site: mode=headless, duty=site, site-role DATABASE_URL; remove all IT factors.

No separate dashboard package/repository or SDK is provided. The existing dashboard uses
the head's same-origin shared API; browsers never receive owner credentials. Both deployments
can use the same Supabase project/database with different restricted database accounts;
there is no copied database to synchronize.

The general `preview:acceptance prepare` helper creates an integrated/local fixture with
permissive runtime policies. It cannot be converted safely by changing mode variables
alone. If using that fixture for wireless work, follow the policy/role review described in
[hosted preparation](HOSTED-VERIFICATION.md#2-prepare-isolated-provider-resources) before cutover.

## Direct access

Select `--gateway=direct` in the owner cutover and DOVETAIL_OVERWATCH_GATEWAY=direct on the
head. No Cloudflare configuration is required. The canonical HTTPS head origin is checked;
the login screen is Internet-reachable, while data access still requires the protected IT
password, independent secret and authenticator code. Normal/member and guest issuance remain
disabled. Keep IT factors exclusively on the head and preserve the existing session/CSRF,
rate-limit, SQL and audit protections.

Direct audits record the single IT seat, session and database source. They do not identify
which human used shared IT credentials; no synthetic operator identity is created. When
handing the seat to another person, use the existing host-side handover process to rotate
password, independent secret, TOTP seed and credential generation. Session revocation does
not erase a former operator's knowledge of unchanged credentials.

The dashboard shows the installation, access profile and session audience. These describe
server-selected session authority; browser values never grant permissions. Direct audits
still cannot distinguish humans sharing the IT credentials.

## Cloudflare Access

Select `--gateway=cloudflare` in the owner cutover and DOVETAIL_OVERWATCH_GATEWAY=cloudflare
on the head. Existing wireless policy is migrated to this profile. All gateway settings remain
mandatory; absence, invalid tokens or gateway failure never fall back to direct access.

Create an Access team and a self-hosted application covering **every path** of the private
hostname. The team domain looks like `your-team.cloudflareaccess.com`: it identifies the
login issuer, not your dashboard's address. The application AUD is a separate 64-hex value,
also distinct from Dovetail's audience UUID. Allow named operators with the chosen identity
provider, MFA, device posture and session lifetime. Avoid bypass policies/service-token-only
operator access. Set the private Vercel environment:

```text
CLOUDFLARE_ACCESS_ISSUER=https://YOUR_TEAM.cloudflareaccess.com
CLOUDFLARE_ACCESS_AUDIENCE=
CLOUDFLARE_ORIGIN_SECRET=PRIVATE_CANONICAL_32_BYTE_BASE64URL_SECRET
```

Proxy the canonical Vercel custom hostname through Cloudflare. Configure an edge request
header rule to **overwrite** `x-dovetail-origin-secret` with the independent private origin
secret. Never expose it to browsers or preserve a client-supplied value. The origin requires
the exact canonical origin, this proof and a verified `Cf-Access-Jwt-Assertion`: fixed issuer,
application audience, RS256 signature, expiry, issued-at and human subject/email. Key lookup
failure denies access. Keys come only from the configured issuer's `/cdn-cgi/access/certs`,
following [Cloudflare token validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

Both hosting adapters gate private shell/API requests. Alternate Vercel origins/previews
fail origin/proof checks. Static assets contain public client code, never IT factors.
Verify actual forwarding and every alias in a hosted rehearsal. Gateway failure has no
public IT fallback. Each private session/audit binds an issuer/subject hash; another operator
cannot reuse it. Raw Access JWTs/emails are not logged. Database source stamping prevents
public impersonation of private IT audits. Review retention/access for operator/IP/session refs.

## Supabase Storage credentials

The adapter's `sb_secret_` key resolves to `service_role` and bypasses row-level security. See
[Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys).

RLS bypass does not bypass PostgreSQL object permissions. Existing migrations revoke
application table/column/sequence/routine privileges from PUBLIC, anon, authenticated and
service_role, including inherited/assumable exposure checks. Wireless startup repeats the
read-only catalog audit and refuses provider grant drift before serving. Same-project
Storage is permitted only with this boundary intact; a second project is optional.

The private, finite bucket holds shared business files, never IT backups, credentials or
recovery material. A compromised public process can still read/write these business files
and abuse other provider APIs available to the key. Disable the unused Data API and verify
actual key-based HTTP reads/RPCs cannot reach protected application objects in a hosted
rehearsal. Audit grants after custom SQL changes; owner/security-definer functions can
otherwise reopen the boundary. Restricted Storage credentials are a future hardening option.

New IT upload/download URLs use an authenticated same-origin proxy bound to installation,
audience, epoch, session and operator. Redemption, attachment and streamed reads recheck
authority; cleanup confirmations have the same scope. Provider URLs remain server-side.
IT proxy uploads have a 4 MiB limit for Vercel compatibility. Ordinary uploads retain existing
limits. Buffered bytes and provider operations already in flight cannot be recalled, while
stale attachment is denied. Include these in the cutover/drain procedure.

## Verification gates

Local tests cover both gateway profiles, legacy session upgrade, ordinary continuity, disabled routes,
cross-runtime sessions, operator JWT failures, effective SQL roles, owner previews/replay,
audit rollback, stale file/cleanup handles and independent-connection PostgreSQL lock waits.
Shared response fixtures parse against the [generated OpenAPI schemas](overwatch.openapi.json).
CI checks schema drift with `bun run api:check`.

Profile transition contracts cover direct→Cloudflare→direct replacement, required new SQL
role/audience, revoked sessions, old file handles/upload intents/cleanup confirmations,
and real SQL writes queued across cutover. HTTPS browser fixtures exercise the existing UI
through direct and controlled Cloudflare admission, including mobile layout. Those synthetic
gateway checks do not certify real Cloudflare/Vercel forwarding or Supabase provider grants.

The [hosted direct-profile pass](OVERWATCH-HOSTED-VERIFICATION.md) covers the canonical
site/head pair, actual SQL roles, IT MFA, target metadata, logs/accounts, logout and responsive
dashboard. It does not cover hosted file transfer or profile replacement. The Data API probe
returned HTTP 503/PGRST002, which is not evidence of intentional denial.

Remaining hosted gates include successful Storage-key HTTP denial against IT SQL, private
bucket operations for the wireless pair, legacy URL drain, backup/recovery and agreed
latency/pool/stream budgets. Cloudflare additionally needs real operator/device login and
revocation, forwarding/origin-proof and alternate-origin/alias denial checks, plus the
browser workflow through Access. Never declare activation complete from a mode command alone.
