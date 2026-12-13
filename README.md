# SafarSathi

SafarSathi is a Pune carpooling marketplace in development. This checkpoint supports a locally persisted workflow for offering a journey, finding a shared segment, requesting seats, accepting a request, and canceling a reservation. The local app uses fictional profiles and estimated fixture routes.

## Run locally

Install Node 24 and pnpm 10.33.0, then run:

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

Open [SafarSathi](http://127.0.0.1:5173). An embedded PostgreSQL engine stores development state in `.safar-data`. A fresh checkout does not require service credentials. To try the built app on the same origin as the API, run `pnpm build` followed by `pnpm start` and open [the built app](http://localhost:4310).

With Docker installed, `docker compose up --build` starts the fixture app and a PostGIS database at [localhost:4310](http://localhost:4310).

## Try the marketplace

1. Sign in as **Aarav**, then open **Find a ride** and search **Wakad → COEP area**.
2. Request a seat with **Mira Deshpande**. The request appears in **Inbox** as awaiting the driver.
3. Switch to **Mira** from **Profile** and accept the request in **Inbox**.
4. Switch back to **Aarav** and open **My rides** to see the confirmed booking. You can cancel it before departure.
5. As **Mira**, use **Offer a ride** to inspect a fixture route and publish it to General, an approved community, or both.

The illustrated map works without an external map service. **Open street map** requests tiles from OpenFreeMap. The fixture route times and paths remain illustrative in either view.

The managed profile supports Google sign-in, Pune address lookup, road-route preview, and comparison through approved meeting points. Configure a separate staging environment using the [managed staging runbook](docs/runbooks/managed-staging.md). Real bookings remain closed.

## Verify

`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, and `pnpm build` run the local checks. Install Chromium with `pnpm exec playwright install chromium` before running `pnpm test:e2e`.

`pnpm release:check --ledger-only` validates the requirements ledger. `pnpm release:check` blocks release while evidence is outstanding. Read [implementation status](IMPLEMENTATION_STATUS.md), [architecture](docs/architecture.md), [the API contract](docs/api/openapi.yaml), and [the pilot runbook](docs/runbooks/pilot.md) before planning a deployment.
