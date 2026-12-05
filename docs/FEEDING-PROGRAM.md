# Feeding Program

The app starts at **Login**. Admins create other admins and named officers, schedule meals,
register participants, and download labels. The **Accounts** list contains only usernames.
Officers prepare the browser on their assigned phone, then use **New QR scan** and
**Confirm food given** at the station. Each printed identity works for every meal.

## Set up a private installation

Use a dedicated PostgreSQL database and separate owner and runtime credentials. Follow the
repository’s [database provisioning](DATABASE.md) and [headless Overwatch procedure](OVERWATCH-DEPLOYMENT.md).
From the repository directory, install dependencies and run the owner commands using
the private direct database URL.

```sh
bun install --frozen-lockfile
bun run db:admin probe
bun run db:migrate
bun run db:admin provision-runtime
bun run db:admin check
bun run overwatch inspect
```

For an existing reviewed runtime role, run `bun run db:admin grant-runtime`.
Preview `bun run overwatch mode --installation=INSTALLATION_UUID --epoch=CURRENT_EPOCH --mode=headless`
and apply the same command with `--apply --confirm=PREVIEW_TOKEN`. Supply the first admin’s
username and password privately through `ADMIN_BOOTSTRAP_USERNAME` and `ADMIN_BOOTSTRAP_PASSWORD`.
Preview `bun run overwatch bootstrap-admin` and apply with its own confirmation. Remove
bootstrap inputs after use.

Set these private runtime inputs in addition to the restricted `DATABASE_URL`,
`SESSION_SECRET`, and exact `APP_ORIGIN`.

| Setting | Value |
| --- | --- |
| `DOVETAIL_SITE_PROFILE` | `feeding` |
| `DOVETAIL_OVERWATCH_MODE` | `headless` |
| `DOVETAIL_RUNTIME_DUTY` | `site` |
| `FEEDING_SIGNING_KEY` | Private P-256 signing key in PKCS#8 PEM format |
| `FEEDING_QUEUE_KEY` | Private RSA key in PKCS#8 PEM format, at least 2,048 bits |

Use independently generated keys, for example `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256`
and `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`. Send their output directly
to a private file or secret manager. Values can contain real line breaks or escaped `\n`.
Back up the queue key alongside the database. Replacing the queue or signing key requires
synchronizing prepared phones and reconciling held receipts first.

Keep owner credentials, IT factors, and bootstrap inputs off the serving deployment. Use
private Supabase Storage for Vercel or the repository’s private-disk configuration for native
Bun. Run `bun run modules:sync` with the feeding profile and runtime credentials, then build
and start the site.

```sh
bun run build
bun run start
```

For desktop development, `NODE_ENV=development` with `APP_ORIGIN=http://localhost:3000`
and `DEV_INSECURE_LOCALHOST=true` permits the native build to run on localhost.
Use the built site to exercise the service worker. Field phones require a reachable HTTPS
origin. Stage each Vercel target using the repository’s [hosting procedure](HOSTING.md).

## Prepare the station

1. In **Program setup**, enter the IANA timezone, service dates, and meal sessions. Create
   staff accounts in **Accounts** and assign named officers in **Program setup**.
2. Register participants ahead of the event. Use the approved display name on the label
   and reuse the same ID when reprinting or enrolling an existing participant.
3. Measure the card and band stock, set the corresponding dimensions under **Print labels**,
   then print at actual size. Test an ordinary reader in airplane mode and wrap a printed
   band around a wrist before testing the officer scanner. Keep the printed code clear of
   the seam and keep a prepared PDF available for emergency reprints.
4. Assign each screen-locked phone to a named officer. Sign in online in the exact browser
   or Home Screen app that will be used, prepare it, and wait for **Ready offline**.
   Check camera, manual ID entry, and a full offline reopen. Reconnect during breaks.
5. At close, use **Sync now** and resolve held receipts before clearing browser data.
   Use assigned participant groups when several stations operate offline. Each station sees
   downloaded history plus locally saved handovers. Use one station when immediate shared
   history is essential and the venue lacks a reachable shared service.

## Trace a receipt in headless mode

For a missing meal, open **Sync status** on the original phone. Record the receipt ID, device
label, and displayed state. A pending receipt may exist only on that phone. Preserve its
browser data, reconnect, and use **Sync now**. For a failed save, reconcile the station’s
fallback record with the officer who made the handover.

In the dashboard, filter the **Distribution log** by receipt. Compare the original service
date and time with the server receipt time. **Devices** shows the most recent reported
pending count and when the phone sent it. To recover a held entry from a revoked device,
sign in as an admin on the original browser, select the program, and use **Preview recovery**.
Review the listed entries and apply with a reason. The ledger records the original officer
and device alongside the recovering admin.

For an API error reference, use restricted host access to look up the request ID in the
`application_error` audit rows or the sanitized host fallback. Technical support details
use receipt and request IDs, timestamps, and statuses. Keep names, QR payloads, and
credentials out of support messages.

## Verify and rehearse

Use the repository’s disposable database, unit, embedded, browser, and hosting suites.
The feeding browser test exercises both admin account creation and an offline restart in Chromium.
Run the two-day field rehearsal with the intended phones, printer, and stock.

| Exercise | Expected result |
| --- | --- |
| Advance registration, reprint, and manual lookup | Duplicate names get distinct IDs, and an intentional reprint retains its issued identity |
| Day 1, hand over and sync | One confirmed package and one person served |
| Day 2, close and reopen in airplane mode | The officer can read Day 1 history and save a second handover locally |
| Day 3, reconnect and replay twice | One program-wide person, one person per service day, two packages, and the original dates and actors |
| Two offline stations serve the same meal | Both confirmations remain visible and a reviewed correction updates totals |
| Device loss and restore rehearsal | Revocation prevents ordinary uploads, recovery preserves attribution, and replay reconciles pending work to the restored backup |

Record the browser and OS builds, physical stock and scale, app build, receipt IDs, and
outcomes. Restore into an isolated database, verify the backup recovery point, and account
for any already-acknowledged receipts created after that point.
