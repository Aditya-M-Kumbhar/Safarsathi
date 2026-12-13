# SafarSathi implementation status

Checkpoint dated 13 December 2026. The local marketplace and managed sign-in and route planning are implemented with provider-contract test evidence.

## Running code

- React web app with native keyboard controls, responsive five-item navigation, fixture route map and optional OpenFreeMap basemap.
- Fixture profiles and signed same-origin sessions, General and approved community scopes, community creation, owner approval and rejection, and expiring invitations with atomic usage and revocation.
- Directed fixed-stop journey preview, private and public publication, segment search, passenger requests, driver consent, participant booking details, cancellation, capacity release and idempotent command handling.
- PostgreSQL migration 001, embedded local development database, optional networked PostgreSQL driver, container and Compose definitions, CI and a versioned requirements ledger.
- PostgreSQL migrations 002–003 add deployment isolation, encrypted managed sessions, PKCE attempts, route quotas, and approvals for vetted meeting points. Google OAuth and Geoapify are exercised in automated tests against synthetic upstream responses. Road comparison includes directed walking, timed stops, bounded detour and arrival checks.
- Migration 004 adds a retrying notification worker, private inbox updates, safety reporting, and an audited staff queue. Supabase TOTP verification rotates the local session before an assigned staff member can review reports or manage intake. Intake is closed by default and does not provide emergency dispatch.
- The site uses the supplied Safar Sathi brand artwork and a simplified mobile and desktop layout.

## Decisions and limits

The fixture booking implementation uses fixed synthetic stops and a global transaction lock. The managed journey planner accepts addresses and routes through approved meeting points. Provider road coverage and legal pedestrian access still need field verification. Vehicle evidence, route edits, recurrence, live location, and external push delivery remain open.

A public ride release remains blocked. Managed startup validates HTTPS, PostgreSQL TLS, provider settings and the environment’s database identity. Real Google consent and MFA on staging, field route validation, native tracking, safety staffing, broader admin workflows, pricing approval and payments, and compliance work remain outstanding.

## Evidence and resume instructions

Run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, and `pnpm test:e2e` from the repository root. Install Chromium with `pnpm exec playwright install chromium`. Validate the checkout with `pnpm release:check --ledger-only`. The full release check is expected to fail while gates are open.

Verified locally on Windows with Node 24.21.0 and migration 001. The frozen install, lint, typecheck and web build passed. The five unit tests, four embedded PostgreSQL integration tests, and four Chromium tests passed. The integration suite exercised private direct-ID visibility, atomic final invitation use, revocation, overlapping passenger journeys, and 100 attempts for the last seat. The browser suite exercised search through cancellation, private ride publication, the keyboard entry point, a 320-pixel viewport, and rejection of cross-origin writes. Vite warns about the deferred MapLibre bundle size.

The pure synthetic projection and seat sweep benchmark measured p95 of 0.38 ms, 1.53 ms and 8.05 ms for 100, 1,000 and 10,000 fixture journeys respectively. Those figures cover pure computation. Database and end-to-end performance remain unmeasured.

GitHub Actions is configured to repeat integration tests with a PostGIS service. Docker and PostGIS container verification require a Docker-capable host. Usability with recruited participants, field road and device tests, operations rehearsal, credentials and legal review remain pending.

1. Provision isolated managed staging using [the managed runbook](docs/runbooks/managed-staging.md) and verify real Google OAuth and Pune provider responses.
2. Add spatial persistence, operations review for meeting points and provider-aware marketplace availability.
3. Add vehicle verification, audited launch-policy administration, and indexed resource reservations with PostgreSQL exclusion constraints.

Read [the requirement ledger](docs/requirements.csv) and [pilot runbook](docs/runbooks/pilot.md) before enabling real services.
