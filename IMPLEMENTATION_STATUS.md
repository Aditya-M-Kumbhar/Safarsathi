# RideNSync implementation status

## Current checkpoint

On 15 December 2026, the hosted pilot was reachable and the ride marketplace was open. The [README’s documentation section](README.md#website-guide) covers dated discovery, driver-selected points, later vehicle review, optional contact sharing, route-segment reservations, physical pickup and drop-off, privacy controls, and test evidence through migration 010. The latest verified [CI run](https://github.com/Aditya-M-Kumbhar/Safarsathi/actions/runs/49478638343) includes disposable PostgreSQL, browser tests, and a Docker smoke test. The [requirements ledger](docs/requirements.csv) still tracks unmet release requirements.

## Historical checkpoint

Checkpoint dated 14 December 2026. The booking demo and managed sign-in and route planner have provider-contract and browser-test evidence.

## Running code

- React web app with keyboard controls, responsive navigation and a live OpenFreeMap basemap by default. The main site uses worldwide address suggestions once Geoapify is configured, plus map pins and coordinate entry. Preset stops are confined to the booking demo.
- Migration 011 adds global coordinates, indexed route bounds, and long-distance seat segments. Managed searches use the visitor’s selected calendar day in the device time zone and can find intermediate pickups on trips scheduled to depart the previous day. The Pune demo and its recurring schedules keep their fixture geography and time zone.
- Migration 012 adds private per-booking price offers and fixed confirmed amounts. Migration 013 indexes ride countries, scopes address and ride searches, and uses the selected country for map focus and currency. Migration 014 removes the platform's expense-based price caps at the operator's direction. Drivers with submitted vehicle details can enter a per-seat price and passengers can negotiate independently; review status remains visible. Local fare regulations still apply. The website automatically previews the road route when both endpoints are selected, supports device pickup location, and displays active ride updates through Sonner toasts as well as optional browser alerts. Online payment collection is outside this implementation.
- Migration 015 permits offers and counteroffers above or below the listed price. Scheduled rides can be started by their drivers when ready, and the notification worker informs confirmed passengers when a ride becomes active. The website offers browser notification permission after sign-in and supports account-specific alert controls in Profile.
- When a selected travel date has no matching rides, the finder searches seven calendar days on either side with the same route, country, and seat requirements and labels each available alternative by its day difference.
- Opening a matched ride compares pedestrian routes to nearby on-route meeting points, checks direction and segment capacity, and keeps the shortest verified walking pair among the candidates. Confirmed passengers can launch Google Maps directions to pickup and onward from drop-off with their preferred travel mode. Their requested endpoints are stored privately in the booking's meeting plan; older bookings use the existing meeting points.
- Migration 016 adds explicit vehicle navigation type. The driver itinerary is derived from committed booking intervals, combines passengers at the same stop, and retains original endpoints. Google Maps links preserve remaining stop order, split into supported waypoint sections, and support reopening after verified pickups, drop-offs and eligible unboarded cancellations. The in-app map retains independent GPS and route progress, with stale location indicators and recovery after a browser or TWA interruption. The routing provider supplies distance and duration, so in-app ETAs are estimates without live traffic or turn-by-turn instructions. The Android package remains a browser-based TWA without a native background GPS service.
- Migration 017 adds short-lived, pseudonymous fleet speed observations with route-specific traffic overlays and adjusted ETAs once three distinct drivers report fresh speeds. The optional self-hosted Valhalla adapter map-matches probes to versioned directed road edges. In-house corridor observations remain possible without a Valhalla host. A driver starting a ride begins GPS sharing on the starting device when permission is available; existing stop and resume controls remain. Provider failure and sparse coverage retain ordinary estimates. Field traffic accuracy and live Valhalla hosting remain unverified.
- Fixture profiles and signed same-origin sessions, General and approved community scopes, community creation, owner approval and rejection, and expiring invitations with atomic usage and revocation.
- Directed fixed-stop journey preview, private and public publication, segment search, passenger requests, driver consent, participant booking details, cancellation, capacity release and idempotent command handling.
- PostgreSQL migration 001, embedded local development database, optional networked PostgreSQL driver, container and Compose definitions, CI and a versioned requirements ledger.
- PostgreSQL migrations 002–003 add deployment isolation, encrypted managed sessions, PKCE attempts, route quotas, and approvals for vetted meeting points. Google OAuth and Geoapify are exercised in automated tests against synthetic upstream responses. Road comparison includes directed walking, timed stops, bounded detour and arrival checks.
- Migration 004 adds a retrying notification worker, private inbox updates, safety reporting, and an audited staff queue. Supabase TOTP verification rotates the local session before an assigned staff member can review reports or manage intake. Intake is closed by default and does not provide emergency dispatch.
- Migration 005 adds bounded recurring departures in India Standard Time, per-departure exceptions, and community roles with audited access changes and protected ownership transfer. A published series materializes its selected departures together. An overlap rejects the series and leaves existing rides intact.
- Migration 006 adds privately saved road-journey drafts. Guest autocomplete runs through the same-origin API and a durable quota. Browser tests exercise keyboard selection, arbitrary coordinates, map pins and draft persistence. Docker and the Render Blueprint include readiness checks.
- Migration 007 adds the managed free-ride marketplace, role-restricted manual driver and vehicle review, whole-trip seat reservations, pickup codes, and consent-based foreground web tracking. The marketplace remains closed until the operator opens approved intake. The application stores review references and expiry dates rather than copies of documents.
- The website uses the supplied RideNSync logo, navy and gold brand palette, matching install icon, and responsive mobile and desktop layout. Existing deployment URLs and account identifiers are retained.
- Android release 1.1.0 retains the existing application ID and signing identity, uses the RideNSync branding, and declares both the legacy Render and `ridensync.in` origins. The server redirects legacy page links after the operator changes its public origin to the verified new domain. See [custom domain configuration](docs/runbooks/custom-domain.md).

## Decisions and limits

The managed marketplace books whole rides between vetted endpoints. The planner separately compares journeys through approved meeting points. Address and routing provider tests used simulated responses. Browser tracking shares only the latest position during an active ride. Native background tracking, field road validation, verification operations on real accounts, recurring-series edits and external push delivery remain open.

A public ride release remains blocked. Managed startup validates HTTPS, PostgreSQL TLS, provider settings and the environment’s database identity. Real Google consent and MFA on staging, field route validation, native tracking, safety staffing, broader admin workflows, pricing approval and payments, and compliance work remain outstanding.

## Evidence and resume instructions

Run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, and `pnpm test:e2e` from the repository root. Install Chromium with `pnpm exec playwright install chromium`. Validate the checkout with `pnpm release:check --ledger-only`. The full release check is expected to fail while gates are open.

Verified locally on Windows with Node 24.21.0. The frozen install, lint, typecheck, web build and production dependency audit passed. The test suites cover route feasibility, provider response validation, managed session security, atomic invitations, recurring departures, community-role isolation, notifications, safety operations, the keyboard entry point, a 320-pixel viewport, and rejection of cross-origin writes. The last-seat check uses 100 concurrent attempts. Vite warns about the deferred MapLibre bundle size.

The pure synthetic projection and seat sweep benchmark measured p95 of 0.38 ms, 1.53 ms and 8.05 ms for 100, 1,000 and 10,000 fixture journeys respectively. Those figures cover pure computation. Database and end-to-end performance remain unmeasured.

GitHub Actions is configured to repeat integration tests with a PostGIS service. Docker and PostGIS container verification require a Docker-capable host. Usability with recruited participants, field road and device tests, operations rehearsal, credentials and legal review remain pending.

1. Provision isolated managed staging using [the managed runbook](docs/runbooks/managed-staging.md) and verify real Google OAuth and Pune provider responses.
2. Add spatial persistence, operations review for meeting points and provider-aware marketplace availability.
3. Rehearse the [managed pilot workflows](docs/runbooks/managed-rides.md) with vetted participants. Validate headed mobile devices, live routing, safety staffing, and manual verification before expanding the service.

Read [the requirement ledger](docs/requirements.csv) and [pilot runbook](docs/runbooks/pilot.md) before enabling real services.
