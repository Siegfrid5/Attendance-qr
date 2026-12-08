# Feeding Program

The app starts at **Login**. Admins use the **Program dashboard** to schedule rounds,
assign officers, register participants, and download labels. Officers use **Scanning station
mode** to scan labels and record the foods they hand out. Each printed ID can be reused
across rounds and programs.

## Continue development on another device

Install Git, Bun 1.3.14 or newer, and Node 22.20.0 or newer within Node 22.x.

```sh
git clone https://github.com/Siegfrid5/Attendance-qr.git
cd Attendance-qr
bun install --frozen-lockfile
bun run typecheck
```

Start feature changes in `modules/feeding/`. Database definitions and migration history live
in `db/schema/` and `db/migrations/`. Follow the private setup below to run a fresh local copy.
To continue with existing records, use the same private database or restore a backup.
Bring the installation's existing feeding keys when moving its data.

## Neon and Vercel

Select **Postgres database** in Neon. The feeding app stores participants, assignments and
receipts in Postgres, renders QR-label PDFs on demand, and keeps pending offline receipts
on the officer's phone. Both staff roles use the app's own login. Singapore matches the
Vercel function region in this checkout.

1. Install the Neon CLI and link the intended project and branch from the repo root.
   On a fresh checkout run `neon init -y --org-id ORG_ID --project-id PROJECT_ID --branch production --services postgres`,
   then `neon deploy`. The CLI writes its connection variables into ignored `.env.local`
   (or an existing `.env`). The default role on a new project is the database owner.
2. In the private owner settings below, use Neon's **unpooled** `DATABASE_URL_UNPOOLED`
   as `DATABASE_URL_DIRECT`. For the pinned Postgres.js driver, keep the endpoint, role,
   password and database and use `?sslmode=verify-full` as the URL query for **both**
   owner and runtime. This verifies the server certificate and hostname. The
   `channel_binding` parameter in Neon's libpq example is unsupported by this driver.
3. Follow the owner setup below. After migrations use `provision-neon-runtime` for a
   **new** role. It creates `dovetail_runtime` with a database-generated initial password
   and the app's reviewed grants. Before first use, replace that one-time password through
   the Neon console's **Reset password** action, or in PowerShell run
   `neon roles reset-password dovetail_runtime --branch production | Out-Null`.
   Select this role and **Pooled connection** in Neon's **Connect** dialog for the
   runtime `DATABASE_URL`. Complete the headless cutover, first-admin bootstrap and
   module synchronization before serving traffic.
4. On Vercel, import the repository root. In the testing project's environment, enter
   only the runtime settings below. Set `NODE_ENV=production` and `APP_ORIGIN` to the
   stable HTTPS domain without a trailing slash. Omit `DEV_INSECURE_LOCALHOST`.
   Keep the Neon CLI's owner env file on the setup machine. Deploy the app using the
   checked-in Vercel build configuration. On both phones open that domain at `/feeding`.

The Neon CLI deploys the database policy. Vercel serves the web app and its API.
See [Neon pooling](https://neon.com/docs/connect/connection-pooling) and
[database roles and passwords](https://neon.com/docs/manage/roles).

## Set up a private installation

Use separate owner and runtime logins. For disposable development with PostgreSQL 17,
`docker compose up -d --wait` starts the repository's test database at `127.0.0.1:5433`.
The database name, owner login, and throwaway password are in
[docker-compose.yml](../docker-compose.yml). For persistent development or deployment,
follow [database provisioning](DATABASE.md).

Create an ignored `.env.owner` file in the repo directory with these settings.

| Setting | Value |
| --- | --- |
| `DATABASE_URL_DIRECT` | Direct connection URL for the database owner |
| `DATABASE_RUNTIME_PASSWORD` | For standard Postgres provisioning, a private password with 24–256 printable ASCII characters and no spaces. Neon manages the serving password. |
| `OVERWATCH_OWNER_SECRET` | Independent random 32-byte secret encoded as base64url |
| `ADMIN_BOOTSTRAP_USERNAME` | First admin username you choose privately |
| `ADMIN_BOOTSTRAP_PASSWORD` | First admin password you choose privately, at least 12 characters |

```sh
bun --no-env-file --env-file=.env.owner run db:admin probe
bun --no-env-file --env-file=.env.owner run db:migrate
```

For a fresh Neon installation run the following command. For a fresh standard Postgres
installation use `provision-runtime` in its place.

```sh
bun --no-env-file --env-file=.env.owner run db:admin provision-neon-runtime
bun --no-env-file --env-file=.env.owner run db:admin check
bun --no-env-file --env-file=.env.owner run overwatch inspect
```

Use `db:admin grant-runtime` for an existing reviewed runtime login. For a new database,
copy `installationId` and `authorityEpoch` from the inspection into the mode command.

```sh
bun --no-env-file --env-file=.env.owner run overwatch mode --installation=INSTALLATION_UUID --epoch=CURRENT_EPOCH --mode=headless
```

Review the preview and repeat the command with `--apply --confirm=PREVIEW_TOKEN`.
After the database is in headless mode, preview the first admin.

```sh
bun --no-env-file --env-file=.env.owner run overwatch bootstrap-admin
```

Repeat the bootstrap command with `--apply --confirm=PREVIEW_TOKEN` from its own preview.
Remove the first-admin inputs from `.env.owner` after it succeeds.

See the [owner mode procedure](OVERWATCH-DEPLOYMENT.md#owner-preview-and-apply) for review
and recovery details.

Create an ignored `.env.runtime` file with these runtime settings.

| Setting | Value for local development |
| --- | --- |
| `DATABASE_URL` | Restricted `dovetail_runtime` connection with its private password |
| `SESSION_SECRET` | Independent random 32-byte secret encoded as base64url |
| `APP_ORIGIN` | `http://localhost:3000` |
| `NODE_ENV` | `development` |
| `DEV_INSECURE_LOCALHOST` | `true` |
| `DOVETAIL_SITE_PROFILE` | `feeding` |
| `DOVETAIL_OVERWATCH_MODE` | `headless` |
| `DOVETAIL_RUNTIME_DUTY` | `site` |
| `FEEDING_SIGNING_KEY` | Private P-256 signing key in PKCS#8 PEM format |
| `FEEDING_QUEUE_KEY` | Private RSA key in PKCS#8 PEM format, at least 2,048 bits |

Generate keys for a new installation in the ignored `.local/` directory.

```sh
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out .local/feeding-signing.pem
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out .local/feeding-queue.pem
```

Copy the private PEM contents into the corresponding runtime values using quoted
multiline values or escaped `\n`. Keep the key files private.
Back up the queue key alongside the database. Replacing the queue or signing key requires
synchronizing prepared phones and reconciling held receipts first.

Keep owner credentials, bootstrap settings, and IT factors in the owner environment.
Keep the same signing and queue keys across releases of the same installation.

```sh
bun --no-env-file --env-file=.env.runtime scripts/sync-modules.ts
npm run build
npm run start:feeding
```

Open `http://localhost:3000` and sign in with the admin you created. Rebuild after editing
the frontend to update the service worker and offline assets. Field phones require a
reachable HTTPS origin.

## Prepare the station

1. Create a program from **Program dashboard** and use its checklist to schedule distribution
   rounds, assign officers, and add common foods. If an officer needs an account, create it
   from the assignment screen and then assign the new account to the program.
2. Register participants ahead of the event. Use **New participant** for a new ID or
   **Already has an ID** to enroll someone under the ID printed on their existing label.
   Download a wristband from the registration confirmation or select several participants
   under **Choose labels to download**. The checklist records PDF downloads. Print the
   downloaded file at the station's printer.
3. The default A4 wristband sheet fits seven 190 × 37 mm bands,
   one participant per row. Each QR occupies a 33 mm square including its white border.
   Adjust the dimensions to your stock, print at **Actual size (100%)**, and cut along
   the dotted line centered between each pair of wristbands.
   Test an ordinary reader in airplane mode and wrap a printed
   band around a wrist before testing the officer scanner. Keep the printed code clear of
   the seam and keep a prepared PDF available for emergency reprints.
4. Assign each screen-locked phone to a named officer. Sign in online in the exact browser
   or Home Screen app that will be used, then tap **Scanning station mode**. The station
   opens the sole scheduled round for today automatically. When several are scheduled,
   choose one and use **Change round** if needed. Check camera, manual ID entry, and a full
   offline reopen. Reconnect during breaks.
5. At close, use **Sync now** and resolve held receipts before clearing browser data.
   Use assigned participant groups when several stations operate offline. Each station sees
   downloaded history plus locally saved handouts. Use one station when immediate shared
   history is essential and the venue lacks a reachable shared service.

## Review and finish a program

The admin's **Program dashboard** lists upcoming, ongoing, and finished programs. Open a
program and select **View report** for the distribution log, unique people served, handouts,
and food quantities by unit. Use **Print report** to print those totals and the program's
service dates. Log filters affect the displayed receipts while the report covers the whole
program. Package-only receipts appear as **Food unspecified**.

Use **Unmatched food names** in the distribution log to find foods typed by officers. Review
a receipt to match a name to a program suggestion or correct the quantity of a food line.
The log retains the original wording, unit, quantity, and review history.

To finish an ongoing program early, open **Manage program**, select **End program**, and confirm.
The program finishes immediately and its last service date becomes the date of closure in
the program's timezone. Phones that were offline can still sync receipts captured before
the cutoff. When a phone syncs the closure, it stops offering new scans for that program.

## Trace a receipt in headless mode

For a missing handout, open **View receipts** on the original phone. Record the receipt ID,
device label, and displayed state. **Saved on this phone** means the receipt is stored locally.
**Sent** means the server acknowledged it. Preserve the browser data, reconnect, and use
**Sync now**. For a failed save, reconcile the station’s fallback record with the officer.

Open the program in **Program dashboard** and filter the **Distribution log** by receipt.
Compare the original service date and time with the server receipt time. **Devices** shows
the most recent reported pending count and when the phone sent it. To recover a held entry from a revoked device,
sign in as an admin on the original browser, select the program, and use **Preview recovery**.
Review the listed entries and apply with a reason. The ledger records the original officer
and device alongside the recovering admin.

For an API error reference, use restricted host access to look up the request ID in the
`application_error` audit rows or the sanitized host fallback. Technical support details
use receipt and request IDs, timestamps, and statuses. Keep names, QR payloads, and
credentials out of support messages.

## Verify and rehearse

Use the repository’s disposable database, unit, embedded, browser, and hosting suites.
The feeding browser test covers program setup, downloads, camera fallback, and an offline
restart in Chromium. Run the field rehearsal with first-time admins and officers, the intended
phones, and a printed wristband. Aim for four of five testers per role to finish without
coaching. Ask every officer to explain when a handout is saved and how to tell it was sent.

| Exercise | Expected result |
| --- | --- |
| Advance registration, reprint, and manual lookup | Duplicate names get distinct IDs, and an intentional reprint retains its issued identity |
| Scan a wristband and record rice and milk | One handout with both food lines, their quantities, and their units |
| Enter the same printed ID and record an additional food in airplane mode | Earlier handout and time remain visible, and the second handout is saved locally |
| Reopen offline, then reconnect | One program-wide person, two handouts, and each item's recorded quantity and unit |
| Match a typed food and correct a quantity | The report reflects the review, and the original food lines and review reasons remain visible |
| Device loss and restore rehearsal | Revocation prevents ordinary uploads, recovery preserves attribution, and replay reconciles pending work to the restored backup |

Record the browser and OS builds, physical stock and scale, app build, receipt IDs, and
outcomes. Restore into an isolated database, verify the backup recovery point, and account
for any already-acknowledged receipts created after that point.
