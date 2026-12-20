<p align="center">
  <img src="apps/web/public/ridensync.png" alt="RideNSync logo" width="112">
</p>

<h1 align="center">RideNSync</h1>

<p align="center">Find a free carpool for a local or long-distance journey.</p>

<p align="center">
  <a href="https://safar-sathi-iqtm.onrender.com">Live pilot</a> ·
  <a href="#android-app">Android app</a> ·
  <a href="#website-guide">Website and engineering guide</a> ·
  <a href="#run-locally">Run locally</a>
</p>

<p align="center">
  <a href="https://github.com/Aditya-M-Kumbhar/Safarsathi/actions/workflows/checks.yml">
    <img src="https://github.com/Aditya-M-Kumbhar/Safarsathi/actions/workflows/checks.yml/badge.svg?branch=main" alt="GitHub Actions checks for main">
  </a>
</p>

## One seat, two bookings

![Animated RideNSync booking example showing one seat reserved from A to B, released at B, then reused from B to C. An overlapping A-to-C request is rejected.](docs/assets/seat-reuse.gif)

Two riders can book the same seat on adjacent stretches of a trip. At confirmation, the server rechecks the busiest part of the requested segment inside a PostgreSQL transaction. At pickup, it also checks how many passengers have actually boarded.

| What we measured | Result |
| --- | --- |
| 99 concurrent confirmations on a one-seat trip | Exactly two confirmed bookings, one on each adjacent segment. A spanning request was rejected. |
| 1,000 capacity checks on a synthetic 30 km route with 99 reservations | **6.68 ms p95** for the in-process batch. |
| Automated checks | 39 local tests passed. CI also passed against PostgreSQL with a Docker startup smoke test. |

[Read the seat-capacity case study](docs/segment-capacity.md) · [View the verified CI run](https://github.com/Aditya-M-Kumbhar/Safarsathi/actions/runs/49478638343)

## What you can do

| | |
| --- | --- |
| **Find a ride** | Choose a travel date in your device’s time zone, or enter pickup and drop-off points to find a seat on a matching section of a longer ride. |
| **Offer a ride** | Enter vehicle details, place pickup and drop-off pins, and publish a free trip to General or an approved community. Riders can see when vehicle review is pending. |
| **Coordinate the trip** | Accept seat requests, verify boarding with a pickup code, and record drop-off. Confirmed participants can call each other when phone numbers are shared. |
| **Share location** | Opt in to foreground browser location sharing on an active trip. Confirmed passengers see the latest position while they have access. |
| **Plan and organise** | Search addresses worldwide, compare journeys, save private drafts, manage communities and invite codes, and see updates in the Inbox. |
| **Operate the marketplace** | Use verified owner access or MFA-protected delegated staff tools to review vehicles, manage vetted stops, and control marketplace and safety intake independently. |

React, Vite, and MapLibre power the web app. NestJS and PostgreSQL handle the API and booking transactions. Supabase Auth provides Google sign-in, Geoapify supplies road routing and address search, and Docker packages the Render deployment.

## Website guide

**[Read the full Website and Engineering Guide](docs/website-guide.md)** for screen-by-screen workflows, access rules, API endpoints, data flow, failure handling, deployment steps, troubleshooting, and measured evidence.

[Membership billing setup](docs/runbooks/billing.md) describes the disabled-by-default Razorpay integration and merchant activation steps.

The hosted deployment runs in pilot mode. Benchmark figures describe synthetic workloads. The [requirements ledger](docs/requirements.csv) tracks the remaining field and release evidence.

## Android app

RideNSync for Android uses the hosted site in a Trusted Web Activity. It shares the same accounts, rides, and maps as the website and requires a network connection. The APK supports Android 7.0 and later. A Trusted Web Activity-compatible browser such as Chrome provides the full-screen experience.

[Build and verify the Android APK](android/README.md).

[Connect the new ridensync.in domain](docs/runbooks/custom-domain.md).

## Run locally

Use Node 24 and pnpm 10.33.0 in a fresh checkout with a development configuration.

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:5173](http://127.0.0.1:5173). The map and manual pin controls work out of the box. To try address suggestions and road previews, create a local `.env` from [`.env.example`](.env.example) and supply your own `GEOAPIFY_API_KEY`. The development demo uses fictional accounts and an embedded PostgreSQL database.

To try the booking flow, open **Booking demo** in the footer. Sign in as **Aarav**, search **Wakad → COEP area**, and request a seat from **Mira Deshpande**. Switch to **Mira** to accept it in **Inbox**, then back to **Aarav** to see the confirmed booking in **My rides**.

Use `pnpm build` and `pnpm start` for a same-origin local build at [localhost:4310](http://localhost:4310). With Docker installed, `docker compose up --build` runs the fixture app with a networked PostGIS database on the same port.

## Verify and deploy

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
pnpm benchmark:matching
```

See the [managed staging runbook](docs/runbooks/managed-staging.md) for credentials, migration order, and deployment checks. See the [ride operations runbook](docs/runbooks/managed-rides.md) for the marketplace controls and staff workflow.
