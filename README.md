# SafarSathi

SafarSathi is a Pune carpooling marketplace in development. This checkpoint supports a locally persisted workflow for offering a journey, finding a shared segment, requesting seats, accepting a request, and canceling a reservation. The local app uses fictional profiles and estimated fixture routes.

## Run locally

Install Node 24 and pnpm 10.33.0, then run:

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

Open [Safar Sathi](http://127.0.0.1:5173). The street map, pin selection, and private journey drafts work without map credentials. To enable address suggestions and road estimates locally, copy `.env.example` to `.env`, set `GEOAPIFY_API_KEY`, and restart `pnpm dev`. An embedded PostgreSQL engine stores development state in `.safar-data`. To try the built app on the same origin as the API, run `pnpm build` followed by `pnpm start` and open [the built app](http://localhost:4310).

With Docker installed, `docker compose up --build` starts the fixture app and a PostGIS database at [localhost:4310](http://localhost:4310).

## Try the marketplace

1. Open **Booking demo** in the footer, sign in as **Aarav**, and search **Wakad → COEP area**.
2. Request a seat with **Mira Deshpande**. The request appears in **Inbox** as awaiting the driver.
3. Switch to **Mira** from **Profile** and accept the request in **Inbox**.
4. Switch back to **Aarav** and open **My rides** to see the confirmed booking. You can cancel it before departure.
5. As **Mira**, use **Offer a demo ride** in **My rides** to inspect a fixture route and publish it to General, an approved community, or both.

The default street map displays OpenStreetMap data through OpenFreeMap. Fixture routes appear only in the booking demo with an illustrative route label. On the main site, search and choose any supported Pune address or use **Other ways to set pickup/destination** for pins and coordinates.

The managed profile supports Google sign-in, Pune address suggestions, journey planning, and scheduled carpooling with driver-selected endpoints. Route-matched bookings can reuse seats across non-overlapping portions of a trip. Configure a separate staging service using the Dockerfile, Render Blueprint, and [managed staging runbook](docs/runbooks/managed-staging.md). The [ride pilot runbook](docs/runbooks/managed-rides.md) describes the operator controls.

## Engineering case study

[Preventing overbooking while reusing seats](docs/segment-capacity.md) explains the reservation model, concurrency tests, measured synthetic performance, and remaining operational limits.

## Verify

`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, and `pnpm build` run the local checks. Install Chromium with `pnpm exec playwright install chromium` before running `pnpm test:e2e`.

`pnpm release:check --ledger-only` validates the requirements ledger. `pnpm release:check` blocks release while evidence is outstanding. Read [implementation status](IMPLEMENTATION_STATUS.md), [architecture](docs/architecture.md), [the API contract](docs/api/openapi.yaml), and [the pilot runbook](docs/runbooks/pilot.md) before planning a deployment.
