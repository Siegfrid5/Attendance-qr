# Attendance QR

[![Attendance QR CI](https://github.com/Siegfrid5/Attendance-qr/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Siegfrid5/Attendance-qr/actions/workflows/test.yml)

Attendance QR helps feeding-program staff keep track of who received food. An admin registers participants and prints reusable QR labels. At the station, an officer checks the participant’s round history and records the foods, quantities, and units handed out. A prepared phone can save handouts offline and send its receipts when it reconnects.

**[Open the live testing site](https://attendance-qr-testing.vercel.app/feeding)** · [Installation and operations guide](docs/FEEDING-PROGRAM.md)

## Staff access

Both roles sign in at `/feeding`. The account determines which workspace opens.

| Role | Testing username | Workspace |
| --- | --- | --- |
| Admin | `feeding-admin` | Create programs and rounds, assign officers, register participants, print labels, and review or print program reports. |
| Officer | `phone-test-officer` | Open the scanning station, scan a label or enter its ID, and record the foods given. |

For access to the testing site, ask the maintainer for the password privately. On the original setup computer, the passwords are in `.local/feeding-first-admin.env` and `.local/feeding-test-officer.env`. For a new installation, bootstrap your own first admin and create named officers from **Staff accounts**. [First-admin setup](docs/FEEDING-PROGRAM.md#set-up-a-private-installation)

## Test with two phones

1. **Admin phone** — Create a program in **Program dashboard** and use its checklist to schedule a round, assign an officer, and register a participant. Download a wristband from the registration confirmation.
2. **Officer phone** — Sign in online and tap **Scanning station mode**. Choose a round if several are scheduled for today. Tap **Scan card or wristband**, or enter the printed ID and tap **Find participant**.
3. **Record a handout** — Enter the foods and quantities actually given. Repeat in airplane mode, reopen the station, and reconnect. Check that the receipts show **Sent**, then use **View report** to verify the program totals.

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
