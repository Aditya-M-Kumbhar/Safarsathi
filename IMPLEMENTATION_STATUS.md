# RideNSync implementation status

## Geoapify per-key failover • local fixture evidence

Geoapify now reserves credits separately for each configured key in PostgreSQL. The default cap is 2,990 per key per UTC day. A full or unavailable key can hand off to the next key, while application-wide and guest budgets still apply. The counters use the existing `route_credits` table and survive concurrent requests, restarts, and reordered keys. The first day of tracking counts any previous unattributed use conservatively against each key.

Fixture tests cover early fallback, quota and credential rejections, provider outages, and concurrent rollover at the 2,990 boundary. On 1 January 2027 UTC, Render deployed the per-key limits with four configured key slots and a 10,000-credit combined cap. The first live rehearsal recorded 3,660 successful autocomplete calls, including rollover at 2,990, before the service stopped. The rehearsal resumes from the recorded daily usage after a restart. See the [Geoapify configuration](docs/runbooks/managed-staging.md#configuration-to-collect).

## Geoapify search bursts • local and live-provider evidence

The adapter queues up to 24 waiting requests for 8.5 seconds, runs up to five operations at once, and spaces provider attempts by at least 225 ms per app instance. One atomic database statement reserves the existing UTC daily, per-actor minute and guest credits. If any bucket is full, the whole reservation rolls back. Queue overflow and timeout consume no credits.

The 20-request fixture burst improved from 3 completed searches and 17 immediate 429s to 20 completed searches and no 429s. The final laptop-to-live-provider burst also returned 20 successful searches, with 7.04 seconds p95 and 20 credits reserved. Three live iterations consumed 49 autocomplete credits in total. The available configuration caps daily usage at 2,400 credits, so no 10,000-credit live run was made. These results exercise the updated local adapter against the live provider. The hosted app deployment remains separate.

## HTTP capacity follow-up • local evidence

The local burst reproduced at 6.28 seconds p95 with the same 1,000-request mix. The no-database health endpoint measured 1.25 seconds p95 at the same concurrency. The embedded database serialized separate guest bootstrap reads and each demo search fetched bookings once per candidate. Demo search now returns candidate rides and confirmed segments in one query. Concurrent guest requests share only the in-flight public bootstrap data. Signed-in billing status uses a single database query, and managed search reuses one capacity calculation per candidate.

| Local database | Requests | Concurrent | p95 | Errors |
| --- | ---: | ---: | ---: | ---: |
| Embedded PostgreSQL, after changes | 1,000 | 1,000 | 5.69 s | 0 |
| Embedded PostgreSQL, after changes | 3,000 | 250 | 1.81 s | 0 |
| Loopback PostgreSQL 17.12, after changes | 1,000 | 1,000 | 1.67 s | 0 |
| Loopback PostgreSQL 17.12, after changes | 3,000 | 250 | 400 ms | 0 |

The HTTP runs alternated guest bootstrap and demo ride search using one fixture sign-in. The PostgreSQL run used a disposable Windows cluster. The focused marketplace and managed-ride suites also passed 16 tests against that cluster. Hosted staging, representative signed-in account diversity, writes under mixed load and live provider capacity are still unverified. See the [capacity check procedure](docs/runbooks/managed-staging.md#http-capacity-checks).

## Administration and reliability check • local fixture

The platform and community administration routes share a responsive workspace. The community directory, membership lists and driver review queue render 25 rows at a time. Private proof and payout details load on demand. A repeated chat submission or completed payout record can reuse its original identifier or transfer reference after an uncertain response.

Migration 035 adds indexes for monthly receipt filtering and recent community polls. Apply it after 034 for the directory performance improvement. The directory uses India calendar month boundaries and aggregates membership counts in one pass. Earnings use 64-bit SQL totals, including for prior administrators.

A loopback HTTP test used the development fixture database with an even mix of guest bootstrap and signed-in fixture ride search. Each run completed 1,000 requests without errors. At 25, 100 and 250 concurrent requests, p95 response time was 403 ms, 1,016 ms and 2,640 ms respectively. A separate 1,000-request burst completed without errors at 8,877 ms p95. A local stalled PostgreSQL connection check returned an error after five seconds. These are local fixture and simulated transport results. Managed PostgreSQL, live providers and production-scale capacity remain unverified.

## Regional routing and one-time membership

Schema 033 supports the India checkout. Apply 034 before enabling international orders. The 31-day one-time pass includes four additional access days. Existing paid grants keep their end dates. Monthly mandates keep provider periods. Renewal notices use device-local storage. New bookings and publishing require access when payments are enabled. Active-trip safety remains available.

Configure VALHALLA_IN_URL and VALHALLA_US_URL for regional OpenStreetMap graphs. The global provider remains the fallback. History uses approximate longitude buckets outside the India region. Fixture tests do not demonstrate graph coverage, real traffic accuracy or live payments.

Set BILLING_CURRENCIES only after Razorpay approval with a comma-separated list of enabled ISO currencies. A trusted edge must overwrite X-Billing-Country with its verified two-letter country, strip client headers, inject X-Billing-Proxy-Secret matching BILLING_PROXY_SECRET, and use configured trusted proxy hops. Store secrets outside git. Foreign orders use the order currency and Razorpay INR base amount for community revenue. No foreign AutoPay.

## Route advice and RC PDF support

Migration 033 is needed after 032. Preview and publication compare the default route with a Pune city corridor candidate on northern PCMC to Baramati searches. Heuristic via points and timing tolerances require field validation. A driver can accept a same-minute alternative on a newly published ride with no bookings when more active saved searches match. This does not reroute existing rides retroactively. Only in-memory alternate provider candidates are available outside the corridor. Speed history uses directed corridor medians from at least three probes per sample and three matching days over eight weeks. It does not import vendor traffic or train on user documents.

RC screening renders up to four PDF pages and checks full pages and single-page halves. Synthetic text checks cover model trim suffixes. Test real layouts and resource requirements before relying on this feature.

## RC checks and reapplication • local only

Apply migration 032 after 031. Stage 1 requires matching RC details as well as licence and portrait. Unsupported documents stay in manual review. Reapplication feedback is private to the driver, preserved across revisions and sent only after an owner decision. No earlier internal audit reasons are exposed. RC parsing has synthetic text coverage only.

## Screening monitoring • local only

Apply migration 031 before starting this revision. The platform owner driver directory shows 28 days of screening outcomes, elapsed time and optional manual findings. Only explicit findings for decisive checks enter discrepancy rates. Reviewers see the model output, so review agreement is subject to selection and confirmation bias. No historical labels are inferred. Synthetic tests cover uncertainty routing, owner access and keeping unrelated rejection reasons separate. Real-world calibration remains pending.

## Administration and routing • local changes

Apply migrations 029 and 030 in order after 028 before deploying the new API. The platform owner dashboard at `/admin` links to the driver directory, communities, safety, ride operations, billing and email. Community owners use `/communities/:id/admin`. See [administration rollout](docs/runbooks/administration.md) for assumptions, runtime dependencies and limitations.

Fixture evidence covers private membership review, access removal, payment allocation, withholding settings, restricted bank access, elections, document revision changes, simulated screening outcomes and Valhalla ranking. Local mobile-width Chrome checks used simulated API responses. Live OCR and face performance, payout reconciliation, route accuracy, pilot access and production rollout remain unverified.

Stage 1 is opt-in and advisory. Only a current pass produces a driver notification. Only platform owners can make the final decision. Local tests used a simulated comparator and delivery queue. No live model accuracy, real push delivery or Google Maps parity has been established.

## Current checkpoint

On 15 December 2026, the hosted pilot was reachable and the ride marketplace was open. The [README’s documentation section](README.md#website-guide) covers dated discovery, driver-selected points, later vehicle review, optional contact sharing, route-segment reservations, physical pickup and drop-off, privacy controls, and test evidence through migration 010. The latest verified [CI run](https://github.com/Aditya-M-Kumbhar/Safarsathi/actions/runs/49478638343) includes disposable PostgreSQL, browser tests, and a Docker smoke test. The [requirements ledger](docs/requirements.csv) still tracks unmet release requirements.

## Membership and community update

- Migrations 026–027 add one-time ₹30 UPI payments with 40 days of membership, optional AutoPay, community-attributed collections, encrypted payout details, administrator-managed elections and community conversations. Payment verification and community permissions have synthetic integration coverage. Live payment collection and actual bank payouts require operational verification.
- The welcome email queue and hosted wake schedule retain deferred first-login recipients, cap attempted sends at 299 in a rolling 24-hour window, and preserve durable welcome delivery state.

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
- Migration 018 adds a disabled-by-default membership billing policy, subscription references, a verified payment ledger and durable webhook processing. The two named owner Google identities receive administrative access immediately after verified sign-in. Delegated staff continue to require MFA. Pricing, refund and sample invoice pages are public by URL, and the normal membership navigation is shown after payment activation. See [billing configuration](docs/runbooks/billing.md). Real payment provider approval and live transaction evidence are pending.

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

- Migration 019 adds private encrypted driver document uploads, optional masked Aadhaar and a driver photo. Admin review compares the file revision against the review queue, and the driver remains eligible to publish while pending. See [driver document storage](docs/runbooks/driver-documents.md). Tests use synthetic files and provider responses. Production bucket provisioning and real account end-to-end verification are separate evidence.

- Migration 020 ranks route searches by estimated ordered shared-road coverage and adds private ride alerts for empty route searches. Alerts use stored route samples and the existing outbox on publication or newly freed seats, are limited to five active searches per account, expire after seven days or the requested day ends, and are removed when the corresponding booking confirms or completes. See [ride alert operations](docs/runbooks/ride-alerts.md).

- Migration 021 adds trip-scoped chat, ratings for completed and boarded bookings, ride-linked concerns, private encrypted evidence and audited driver-access suspension. The production schema migration and private evidence bucket were applied, the anonymous storage permission check denied access, and the reporting intake was explicitly opened. Local integration tests use synthetic accounts and a simulated storage provider. Mobile fixture tests cover ride chat and concern navigation; authenticated production workflows still require real-account verification.
- Migration 022 adds in-progress ride discovery for forward pickup segments, route progress checks before acceptance, and grouped alternative requests that are cancelled atomically on confirmation. Driver navigation prompts refresh the existing itinerary with newly confirmed on-route stops. Completed and cancelled ride chats are erased by a database trigger, with booking history, ratings and safety reports retained. Membership prompts appear at ride selection and publication, and badges use verified paid periods and current driver review status. Synthetic integration and browser tests cover late pickup rejection, competing acceptances, chat removal, responsive membership prompts and updated navigation. Real on-road and live subscription verification remain separate evidence.
- Migration 023 adds private verified email contacts, a once-per-account welcome message, and an atomic shared allowance of at most 299 Brevo send attempts in any 24 hours. Administrators can send individual emails, including from driver review records, and see the remaining allowance and the existing-account queue. Uncertain provider responses are held for review to prevent duplicate welcome messages. Existing addresses can be recovered through the server-side Supabase Auth admin API or a one-time verified-address import. Migration 024 adds durable, opt-in browser push subscriptions and a short-lived queue for ride notifications, including requests to join an active journey. Synthetic provider and browser tests exercise quota contention, recipient isolation, opt-out, and mobile admin composition. Live Brevo delivery and notification receipt on real devices require separate verification.
- Migration 025 indexes the pending welcome queue, avoids writes for repeat sign-ins with unchanged email addresses, and calculates the next eligible sending time. The worker drains bounded batches, respects the shared rolling quota, and retains ordinary welcome attempt records for two days and manual or uncertain records for 30 days. The per-account welcome state remains durable after cleanup. The optional Supabase administrator setup in `apps/api/schedule-email-wake.sql` conditionally wakes the hosted service when eligible queued emails exist, with one day of diagnostics for that scheduled job. The 400-account synthetic check exercises 299 first-day sends, 101 deferred sends after capacity returns, a restarted worker, and cleanup without duplicate welcomes.

## Regional Valhalla rollout

Six optional Docker Compose profiles use OpenStreetMap extracts from Geofabrik. Use a reviewed immutable ghcr.io/valhalla/valhalla-scripted image digest as VALHALLA_IMAGE. Start one profile per provisioned machine with docker compose -f compose.routing.yaml --profile in up -d. Replace in with us, ca, gb, au or de. The respective loopback ports are 8101 through 8106. Use separate persistent volumes. Never publish an unauthenticated route port to the internet.

Run node scripts/check-regional-routing.mjs --config for static checks. After graph construction run node scripts/check-regional-routing.mjs in on the host and from the application network using a private endpoint in VALHALLA_IN_URL. Substitute the other country codes as needed. Validate both directions, coverage, graph freshness, latency and capacity before connecting each endpoint. Loopback on a separate host is not reachable by the Render app. Use a private network or protected gateway.

The API prioritizes an endpoint only for journeys wholly assigned to its country. Other configured providers remain available. Fallback routes are cached in memory for one minute. To roll back remove the regional URL. For map updates use a fresh volume and validate a replacement service before switching traffic. Retain the original service until the replacement is verified. Country files are static snapshots without real-time traffic.
