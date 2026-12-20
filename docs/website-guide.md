# RideNSync website and engineering guide

RideNSync is a carpool marketplace with worldwide address search and road routing. Riders can find a free scheduled ride, request seats for all or part of the journey, and coordinate pickup with the driver. Drivers can publish rides, review requests, verify pickup, and share their live location during a trip. The fixture demo uses routes in Pune.

**Deployment snapshot, 15 December 2026.** The hosted site returned HTTP 200 from its readiness check, reported the `pilot` profile, and had ride publishing and booking enabled. Its in-app safety report intake was closed when checked. The checkout also supports an isolated development demo and a separate production configuration. [Live site](https://safar-sathi-iqtm.onrender.com) · [Readiness endpoint](https://safar-sathi-iqtm.onrender.com/api/v1/ready)

## Contents

- [Pages and access](#pages-and-access)
- [Using the marketplace](#using-the-marketplace)
- [Journeys, communities, and support](#journeys-communities-and-support)
- [Architecture and data](#architecture-and-data)
- [Correctness, privacy, and recovery](#correctness-privacy-and-recovery)
- [API entry points](#api-entry-points)
- [Deployment and troubleshooting](#deployment-and-troubleshooting)
- [Test evidence and limits](#test-evidence-and-limits)

## Pages and access

| Page | What it does | Access |
| --- | --- | --- |
| `/` | Shows the journey planner to guests. Opens ride search for signed-in users when the marketplace is open. | Public |
| `/find` | Browse departure dates, search a route segment, and select a ride. | Signed in for live searches |
| `/offer/new` | Choose endpoints, time, seats, and visibility, then publish a ride. When closed, links to the planner and vehicle details remain available. | Signed in with eligible vehicle details to publish |
| `/journey`, `/journey/offer` | Plan a road route, compare journeys, and save or reload private offer drafts. | Guest planning and autocomplete, signed-in route previews and drafts |
| `/my-rides`, `/trip/:id` | See published rides and requests. Eligible users can view a listing while participants manage the ride and booking. | Signed in with ride-level access |
| `/inbox` | See in-app updates, open related rides, and mark items as read. | Signed in |
| `/communities`, `/communities/:id` | Browse communities, preview invite codes, and request or manage membership. | Public directory, signed-in membership actions |
| `/community/create`, `/communities/:id/admin` | Create a community, manage its members, and issue or revoke invites. | Signed in, with community roles for admin actions |
| `/auth`, `/profile` | Google sign-in with required terms acceptance and privacy acknowledgement, profile, ride phone settings, authenticator enrollment, and sign-out. | Public sign-in, account-only profile |
| `/driver`, `/admin/trips` | Submit vehicle details. Staff can review submissions, manage vetted stops, and open or close the marketplace. | Account-only submissions, verified platform owner or assigned staff role with MFA for operations |
| `/safety`, `/admin/safety` | Safety guidance, private reports when intake is open, and staff review and intake controls. | Public guidance, private reports, verified platform owner or assigned staff role with MFA for operations |
| `/privacy`, `/terms` | Public information on website use, data handling, retention, security, and privacy requests. Both pages can render even if account bootstrap fails. | Public |
| `/demo/find`, `/demo/offer`, `/rides/:id`, `/bookings/:id` | Fictional accounts, sample routes, requests, bookings, and bounded recurring ride examples. | Development fixture workflows |

## Using the marketplace

### Find and book a ride

1. Sign in with Google. Open **Find a ride** and choose **Travel today** or a travel date. Dates and displayed times use your device’s time zone.
2. Choose your seat count and **Show all rides for this date** to browse bookable departures you can access. If the selected date has no matches, the app shows bookable alternatives within seven days of that date and labels their day difference. Use **Show more rides** to continue. Your own offers are under **My rides**.
3. To share part of a journey, choose pickup and drop-off suggestions or adjust the pins. Choose **Find matching rides**. Rides that pass near both points in order rank first. When the routing provider returns the requested route, a ride can also qualify by covering at least 70% of that route in the same direction. Opening a matched ride compares walking routes between the requested addresses and nearby on-route meeting points. The shortest verified candidate pair is selected subject to route direction and seat availability. If pedestrian routing is unavailable, the displayed distances remain straight-line estimates.
4. Open a listing and check the suggested meeting points and the driver’s review status. Ask the driver to confirm a safe place to stop. The app labels measured walking distances and straight-line estimates separately.
5. Request one or more seats. The request stays pending until accepted. **My rides** and **Inbox** show the result. Once confirmed, even before departure, choose **Navigate to pickup** or **Navigate to destination** to open Google Maps with the agreed coordinates. Select your travel method in Google Maps and arrive at the agreed pickup point on time. A passenger can cancel an upcoming booking or an unboarded confirmed booking on an active ride.

### Offer and run a ride

1. Open **Driver and vehicle details** and save the vehicle description, registration plate, issuing region, and passenger seat count. A driver with a pending review can publish under the current pilot workflow, and listings label that review as pending. Staff can later approve, reject, or revoke the submission. An approval records a review reference and document expiry dates.
2. Open **Offer a ride** and select public meeting locations, a departure, and available seats. A ride can go to **General** or an approved community. The server validates the coordinates, time, vehicle, visibility, schedule conflicts, and the road route before it creates the listing.
3. In the ride details, accept or decline requests. Confirmation checks capacity again. A segment booking can share a seat with a later non-overlapping booking on the same ride.
4. Start the ride when ready. The app notifies confirmed passengers, closes outstanding requests and updates the active journey time. The driver sees the ordered itinerary with original endpoints and all confirmed pickup and drop-off locations. The navigation sheet provides **Open Google Maps** or **Continue in RideNSync**; it can be dismissed without affecting the ride. Confirmed passengers receive a short-lived six-digit pickup code while the ride is active. The driver uses it to record boarding.
5. Once a passenger leaves the vehicle, choose **Mark dropped off**. The server checks the number of boarded passengers before permitting the next pickup. Finish the ride to complete boarded bookings, mark unboarded confirmed bookings as no-shows, and stop location sharing.

### Contact and live location

- **Profile → Ride phone number** saves an optional number with its country code. On a confirmed upcoming or active ride, the driver can call a passenger who saved a number, and a passenger can call the driver if they saved one. Call buttons use the device’s dialer. Removing a number stops its future display in the app.
- On an active trip, the driver can choose **Share my location** and grant browser location permission. The driver and confirmed passengers can see the latest position. Drivers can stop sharing, and a new sharing session invalidates updates from the previous one.
- The driver itinerary uses the committed route measure for stop ordering. The next stop, remaining distance, estimated duration and full timeline update as bookings are picked up, dropped off or cancelled. Nearby landmarks are shown when a reverse lookup is available; precise coordinates remain the meeting location. Google Maps navigation sections use up to three intermediate waypoints in mobile browsers and nine otherwise. The next section becomes available as the existing stop verification records change. Opening external navigation never marks a stop completed. Google Maps may recalculate roads between the committed points.
- Vehicle type provides the suggested Google Maps mode, with a seat-count suggestion only for legacy records. Drivers may change the mode. When a selected region does not support motorcycle directions, Google Maps offers available transport modes. The in-app map continues independently and shows a distinct live marker and upcoming or completed stops. Location-based ETA and route deviation indicators use the stored road geometry and estimated journey time. Fleet traffic observations adjust covered portions once sufficient data exists. See [fleet traffic](runbooks/fleet-traffic.md).
- The Android TWA and website depend on the browser's geolocation lifecycle. When the browser suspends background access, stale coordinates are hidden and the authorized watcher requests a fresh position on return. Refreshing an active journey restores the driver's existing sharing session. Continuous native background GPS is unavailable in the browser-based Android wrapper.
- The server checks that updates come from the driver and current sharing session, have valid coordinates, accuracy and timestamps, and advance the stored position. The API stops returning a point after 30 seconds without an update. A cleanup job removes old positions while the service is awake, and finishing or cancelling the trip clears the current point immediately. A passenger loses live access when marked dropped off.

## Journeys, communities, and support

| Feature | Behavior |
| --- | --- |
| Address and pin entry | OpenFreeMap provides the basemap, rendered with MapLibre. Geoapify supplies worldwide suggestions and can prioritize the browser’s country preference. Suggestions support keyboard selection, and the committed latitude and longitude appear inside each location field. The map can centre on a selected result for refinement. |
| Map and provider fallback | Users can enter coordinates when address suggestions or tiles are unavailable. The map provides retry controls and an OpenStreetMap link. The planner reports missing routes and provider failures explicitly. |
| Journey previews and comparison | Signed-in users can preview a road route and see estimated driving distance and time. Comparing a driver and passenger journey uses vetted meeting points, directed driving and walking routes, and bounds for wait, detour, and arrival. It can report partial results or an empty list when there are no vetted points. |
| Private drafts | The offer planner can save selected endpoints, departure time, and seat count to the owner’s account. Owners can load or remove drafts. A short-lived browser draft also carries selected locations through sign-in. Saving a draft leaves it private. |
| Community directory and membership | Search groups by name or category. Create a group and become its owner, request membership, leave as a non-owner, or join using a valid invitation. Managed ride publication and discovery check the relevant approvals. |
| Community roles | Owners, administrators, moderators, and members have different capabilities. Staff can review membership requests where their community role allows. Owners control role changes, suspension, restoration, and ownership transfer. A managed ownership transfer requires MFA unless the community owner is also a verified platform owner. |
| Invitations | Owners and administrators can create codes with 1–20 uses, view the issued list, and revoke codes. Codes expire after seven days. Previewing a code leaves its remaining uses intact. Redemption checks eligibility and use count in one transaction. |
| In-app notifications | Seat requests, confirmation, decline, cancellation, and membership decisions can add private Inbox updates. A managed ride update links to its trip page. Items can be marked read. |
| Safety centre | Public guidance remains available. When intake is open, signed-in users can submit structured concerns, optionally link an eligible booking, and see their own report history. The app describes in-app reports as a support channel. |
| Staff workspaces | An operations admin controls marketplace and safety intake separately. A vehicle reviewer processes driver submissions. A safety reviewer reads the private report queue and closes reports with a resolution note. Verified platform owners receive access after Google sign-in. Delegated staff require the assigned role and a current MFA session. |
| Meeting point controls | Operations admins can approve or retire vetted points. Retiring a point cancels applicable scheduled trips tied to it and notifies participants. The interface reports the number of affected active rides for follow-up. |
| Development demonstration | The footer opens a fixture-only booking demo. It exercises fixed-stop and direction-aware matching, seat requests, community visibility, cancellation, and weekly recurrence with single-departure exceptions. |

## Architecture and data

```mermaid
flowchart LR
    Browser["React and Vite web app"] --> API["NestJS same-origin API on Render"]
    Browser --> Tiles["OpenFreeMap tiles via MapLibre"]
    API --> Auth["Supabase Auth with Google sign-in"]
    API --> Geo["Geoapify geocoding and routing"]
    API --> DB[("PostgreSQL")]
    Worker["In-process notification dispatcher"] --> DB
```

- **Browser.** React Router handles pages, TanStack Query manages server state, and shared controls provide keyboard navigation, loading states, form feedback, and responsive layouts.
- **API.** NestJS and Express serve the SPA and JSON endpoints on one origin. Shared Zod schemas constrain input. Service classes handle identity, managed rides, fixture rides, vehicle operations, and safety.
- **Persistence.** Hosted profiles use PostgreSQL over verified TLS. Local development can use embedded PGlite. Migrations `001`–`010` cover identities, communities, ride inventory, quotas, drafts, staff workflows, notifications, contact sharing, and segment capacity. [Migrations](runbooks/migrations.md)
- **Ride data.** A trip links a driver, vehicle review revision, two meeting points, an immutable published route for that trip, schedule, capacity, and optional community. A booking attaches a passenger, seat count, state, and optional on-route interval. The separate current-location row belongs to the trip.
- **Account and operational data.** Account state, encrypted managed session tokens, memberships, opt-in contact information, review references, safety reports, audit notes, and notification delivery state have separate storage and access paths. [Database schema](../apps/api/sql) · [Domain contracts](../packages/contracts)

## Correctness, privacy, and recovery

| Failure or abuse case | What the app does |
| --- | --- |
| The same command is retried | Commands use an actor-scoped idempotency key and payload hash. Replaying the same input returns the stored result. Reusing the key for a different action or payload is rejected. |
| Drivers confirm overlapping requests at once | Booking confirmation takes the marketplace and trip locks, rechecks eligibility and capacity, then commits the reservation and outbox event together. Capacity uses the peak number of booked seats over the requested interval. Adjacent intervals can reuse a seat. [Seat-capacity case study](segment-capacity.md) |
| A driver attempts pickup before there is physical room | Pickup validates the short-lived code and checks current onboard occupancy under the trip lock. A driver records the previous passenger’s drop-off to free that physical seat. Invalid code attempts are bounded. |
| A rider or driver has another commitment | Trip publication and confirmation reject overlapping account commitments, including a time buffer. Trip start rechecks schedules after any shift in departure. |
| A private ID or contact is guessed | Listings check owner or membership visibility, while bookings, phone numbers, and live location have their own participant checks. The vehicle plate and route lines are limited to the driver and eligible booking participants. Phone numbers stay out of search results. |
| An OAuth callback is replayed or sent to the wrong browser | A signed, browser-bound login attempt stores a PKCE verifier and expires. The callback consumes it once. The server verifies the JWT issuer, audience, signature, claims, and local account state. It stores provider tokens using authenticated encryption and issues a secure HttpOnly session cookie. |
| A cross-origin page tries to mutate data | The server checks the request origin for JSON POSTs and validates a session-bound CSRF token for managed actions. Guest autocomplete has its own origin check and quota. Staff actions verify platform ownership or delegated roles with MFA. |
| A map provider slows down or exhausts credits | The server reserves credits atomically in PostgreSQL, caps concurrent upstream calls per process, applies a timeout, and pauses after throttling or transport errors. Guest budgets preserve credits for signed-in requests. Invalid or poorly snapped provider routes are rejected. |
| An Inbox delivery fails | The durable outbox survives restarts. The dispatcher claims rows with `SKIP LOCKED`, deduplicates delivery by event and recipient, retries with backoff, and records a terminal failure after five attempts. |
| A deployment starts with the wrong database or keys | Managed startup checks its configuration and migration version and validates the stored deployment profile. Managed database URLs require certificate and hostname verification. `/health` reports process status and `/ready` checks database access. |

## API entry points

All paths below are relative to `/api/v1`. For exact input validation and response shape, the controller and contracts are the current reference. [API controller](../apps/api/main.ts) · [Managed contracts](../packages/contracts/managed.ts) · [Road contracts](../packages/contracts/road.ts)

| Area | Endpoints and commands |
| --- | --- |
| Service | `GET /health`, `GET /ready`, `GET /bootstrap` |
| Identity | `GET /auth/google/start`, `GET /auth/callback`, `POST /auth/logout`, `GET /auth/mfa`, `POST /auth/mfa/enroll`, `POST /auth/mfa/verify`. `POST /auth/local` is the development fixture entry point. |
| Maps and planner | `POST /road/places`, `POST /road/preview`, `POST /road/compare`, `GET /me/road-drafts`. Commands `road-draft/create` and `road-draft/remove`. |
| Managed discovery | `POST /managed/search`, `GET /managed/my-trips`, `GET /managed/trips/:id`, `GET /managed/points`. Date search accepts `date`, `seats`, optional ordered `pins`, and `page`. |
| Managed bookings | Commands `managed/publish`, `request`, `accept`, `decline`, `cancel-booking`, `cancel-trip`, `start`, `drop-off`, and `finish`, with the `managed/` prefix. Pickup verification uses `GET /managed/bookings/:id/pickup-code` and `POST /managed/bookings/:id/pickup`. |
| Contact and GPS | `GET /managed/contact` and `POST /managed/contact`. `GET /managed/trips/:id/location` reads an authorized live point and `POST` on the same path submits the driver’s update. Commands `managed/share-start` and `managed/stop-sharing`. |
| Vehicle and marketplace operations | `GET /managed/vehicle`, `GET /managed/verification-queue`. Commands `managed/submit-vehicle`, `review-vehicle`, `add-point`, `retire-point`, and `availability`, with the `managed/` prefix. |
| Community and invitations | `GET /communities/:id/members`, `GET /communities/:id/invites`, `POST /invites/preview`, and the `community/*` and `invite/*` commands. The directory comes through bootstrap. |
| Inbox and safety | `GET /me/notifications`, `POST /notifications/:id/read`, `POST /safety/reports`, `GET /safety/reports/me`, `GET /admin/safety/reports`, `POST /admin/safety/reports/:id/close`, `POST /admin/safety/availability`. |
| Fixture rides | `GET /me/rides`, `GET /rides/:id`, `GET /bookings/:id`, `POST /search`, `POST /routes/preview`, and the fixed-stop commands in the marketplace service. |

Send commands to `POST /commands/:domain/:action` with a UUID `Idempotency-Key`. Managed browser writes use the same-origin session and `X-CSRF-Token`. API errors provide a code and message, and handled requests include a correlation ID. [Controller error handling](../apps/api/main.ts)

To browse a date, send a calendar date and seat count to `POST /managed/search`. To match part of a route, include both pins in longitude–latitude order. The response contains `rides`, `more` for pagination, and `partial` when the candidate cap was reached.

```json
{
  "date": "2026-12-20",
  "seats": 1,
  "pins": { "pickup": [73.834, 18.532], "dropoff": [73.846, 18.538] },
  "page": 0
}
```

## Deployment and troubleshooting

1. Use Node 24 and the pnpm version in [package.json](../package.json). Use the [README](../README.md) for the loopback development demo. Keep development and hosted credentials in separate configurations.
2. For a managed environment, configure the exact HTTPS origin, one Supabase project, separate PostgreSQL runtime and migration logins, verified TLS, a Supabase publishable key, a Geoapify key, and three distinct app secrets. Use a separate database for each deployment profile. [Environment template](../.env.example) · [Managed staging setup](runbooks/managed-staging.md)
3. Configure Google in Supabase. Google Cloud’s authorized redirect goes to the Supabase provider callback. Supabase’s redirect allowlist contains the exact app URL ending in `/api/v1/auth/callback`. Google client credentials belong in Supabase.
4. Run `pnpm config:check`, apply `pnpm db:migrate` using the migration login, then run `pnpm deployment:check`. Deploy the root Dockerfile with the runtime login, and use `/api/v1/ready` for Render’s health check. The runtime database URL must point to the mounted CA file when using a custom certificate path. [Dockerfile](../Dockerfile) · [Render blueprint](../render.yaml) · [Migration runbook](runbooks/migrations.md)
5. Confirm the live readiness response, sign-in on the deployed origin, and the marketplace and safety settings separately. Use the release ledger and a staging rehearsal to decide whether the service is ready to expand. [Ride operations](runbooks/managed-rides.md) · [Release requirements](requirements.csv)

| Symptom | Where to check |
| --- | --- |
| Google sends the browser to localhost | Check Supabase’s Site URL, exact app callback allowlist, and Render’s `PUBLIC_APP_URL`. Start a fresh sign-in after fixing them. |
| Render fails with a certificate-chain error | Check the Supabase CA Secret File, the filename and runtime path, and `sslmode=verify-full` in the runtime database URL. |
| No rides appear for a date | Check the pickup date in your device’s time zone, requested seats, and community membership. Your own offers appear under **My rides**. Use date browsing to see whole-ride availability or enter both points to find available segments. |
| The call button is missing | The other person must save a number and the booking must be confirmed for an upcoming or active ride. Check **Profile → Ride phone number** for your number. |
| The tracking marker disappears | Check that the ride is active, the driver opted in, browser location permission is granted, and the driver has a recent location fix. A dropped-off passenger loses live access. |
| Staff controls are hidden | Platform owners should sign in with their verified owner Google account. Delegated staff need the assigned role and a current authenticator session. |
| An Inbox update is delayed | Check worker logs and pending or failed outbox records. The dispatcher runs while the web service is awake. See the staging runbook for the audited requeue workflow. |

## Test evidence and limits

| Evidence | Result |
| --- | --- |
| Concurrency | The fixture test submits 100 last-seat confirmations and accepts one. The managed test submits 99 attempts for adjacent segments of a one-seat trip and accepts one per segment. It also checks a spanning rejection, cancellation and replacement, and an attempted pickup while physically full. |
| Automated coverage | The verified run included 7 unit tests, 17 integration tests, and 15 Playwright tests locally. The test suites cover identity, access isolation, maps fallbacks, keyboard entry, booking state, phone access, pickup and drop-off, GPS, and retries. |
| CI | GitHub Actions passed for commit `88ee55b`, including disposable PostgreSQL/PostGIS, browser tests, and a Docker startup smoke test. [CI run](https://github.com/Aditya-M-Kumbhar/Safarsathi/actions/runs/49478638343) |
| Synthetic capacity benchmark | One local run processed 1,000 checks over a synthetic 30 km route and 99 reservations in 6.680 ms at p95. This measures the in-process calculation. [Benchmark and methodology](segment-capacity.md) |
| Live smoke check | The hosted API reported ready and the marketplace open. That confirms deployment availability at the time of the check. |

Reproduce the test and benchmark results with `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`, and `pnpm benchmark:matching`. Run `pnpm release:check --ledger-only` to validate the ledger structure. The full `pnpm release:check` tracks additional acceptance evidence.

- **Capacity and routing.** Date searches page results. Route searches first check geographic bounds, then check the order and proximity of both pickup and drop-off on each driver’s road geometry and the seats available for that segment. Estimated pickups use progress along the route. Access distances measure straight-line distance to the route. Agree on a safe meeting location with the driver. The separate journey comparator uses provider walking routes and vetted points. The shared marketplace lock remains a throughput constraint.
- **Delivery and availability.** The deployed Render pilot uses a plan that can sleep. Inbox dispatch and stale location cleanup depend on an awake service. Foreground browser positioning and polling support current tracking. Native background tracking remains outside the implementation.
- **Product boundaries.** Live rides are free and scheduled. Vehicle details and review outcomes are supported. Online document uploads, payments, SMS or push notifications, and two-way in-app messaging remain outside the deployed workflow. Recurring ride examples are confined to fixture workflows.
- **Operational evidence.** The repository contains automated and provider checks. Sustained production throughput, field pickup accuracy, observed rider outcomes, and a completed backup and restore drill remain separate evidence to collect.
