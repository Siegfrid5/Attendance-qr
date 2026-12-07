# Attendance QR

[![Attendance QR CI](https://github.com/Siegfrid5/Attendance-qr/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Siegfrid5/Attendance-qr/actions/workflows/test.yml)

Attendance QR helps feeding-program staff keep track of who received a meal. An admin registers each participant and prints a reusable QR label. At the serving station, an officer scans the label, checks the participant’s meal history, and confirms how many packages they handed over. A prepared phone can record handovers offline and sync its receipts when it reconnects.

**[Open the live testing site](https://attendance-qr-testing.vercel.app/feeding)** · [Installation and operations guide](docs/FEEDING-PROGRAM.md)

## Staff access

Both roles sign in at `/feeding`. The account determines which workspace opens.

| Role | Testing username | Workspace |
| --- | --- | --- |
| Admin | `feeding-admin` | Create programs and meals, manage staff, register participants, print labels, and review the distribution log. |
| Officer | `phone-test-officer` | Prepare the assigned phone, scan a label or enter its printed ID, confirm a handover, and sync receipts. |

For access to the testing site, ask the maintainer for the password privately. On the original setup computer, the passwords are in `.local/feeding-first-admin.env` and `.local/feeding-test-officer.env`. For a new installation, bootstrap your own first admin and create named officers from **Accounts**. [First-admin setup](docs/FEEDING-PROGRAM.md#set-up-a-private-installation)

## Test with two phones

1. **Admin phone** — Open **Program setup**, create a program, schedule a meal, and assign the test officer. In **Participants**, register a test participant and use **Print labels** to get their QR code.
2. **Officer phone** — Sign in while online, select the assigned program, and tap **Prepare offline**. When **Ready offline** appears, choose the meal and tap **New QR scan**. You can also enter the printed ID.
3. **Record a handover** — Check the meal history and tap **Confirm food given** after handing over the packages. To test offline use, repeat with the prepared phone in airplane mode, then reconnect and tap **Sync now**. Check the receipt in the admin’s **Distribution log**.

## Run locally

Install Bun 1.3.14 or later and Node.js 22.20.0 or later within the 22.x line.

```sh
git clone https://github.com/Siegfrid5/Attendance-qr.git
cd Attendance-qr
bun install --frozen-lockfile
```

For a fresh installation, follow the setup guide to migrate a development database, bootstrap the admin, generate the feeding keys, and synchronize the module. It lists the owner settings for `.env.owner` and the restricted application settings for `.env.runtime`. [Database and account setup](docs/FEEDING-PROGRAM.md#set-up-a-private-installation)

```sh
npm run build
npm run start:feeding
```

Open [the local app](http://localhost:3000/feeding). Use the HTTPS testing site for a physical phone’s camera and offline preparation.

## Deployment

The `attendance-qr-testing` Vercel project builds this repository from its root. A push to `main` runs `bun run build:vercel` and publishes the web app and API at the same HTTPS address. The Vercel function and the Neon Postgres database run in Singapore. QR labels are generated as PDFs on demand.

Vercel holds the restricted `DATABASE_URL`, `SESSION_SECRET`, `FEEDING_SIGNING_KEY`, and `FEEDING_QUEUE_KEY` as Production Secrets. `APP_ORIGIN` is the stable HTTPS origin. Database migrations and account bootstrap run separately with the owner connection. [Vercel and Neon configuration](docs/FEEDING-PROGRAM.md#neon-and-vercel)

### Database connection pool

The server uses Postgres.js with Drizzle and defaults to one connection per instance. The deployed app uses Neon’s pooled endpoint with the `dovetail_runtime` role. Owner operations use a separate direct connection. [Database provisioning](docs/DATABASE.md)

## Development

| Location | Contents |
| --- | --- |
| [`modules/feeding/`](modules/feeding/) | Admin and officer screens, QR scanning, offline receipts, and the feeding API |
| [`client/`](client/) | Browser entry points, styles, and web app assets |
| [`db/schema/`](db/schema/) and [`db/migrations/`](db/migrations/) | Database schema and migration history |
| [`e2e/feeding.spec.ts`](e2e/feeding.spec.ts) | Browser test covering staff setup, QR labels, offline handover, and sync |

### Verification

```sh
bun run typecheck
bun run test:unit
bun run test:embedded
bun run build:vercel
```

GitHub Actions also runs the real Postgres and Chromium suites. For those checks locally, point `TEST_DATABASE_URL` at a dedicated disposable database, install Chromium with `bunx playwright install chromium`, and run `bun run test:db`, `npm run build`, and `bun run test:e2e`. [CI workflow](.github/workflows/test.yml)

## Developer

Developed by **Siegfrid Santiago**. [GitHub · @Siegfrid5](https://github.com/Siegfrid5) · [siegfridsantiago@gmail.com](mailto:siegfridsantiago@gmail.com)
