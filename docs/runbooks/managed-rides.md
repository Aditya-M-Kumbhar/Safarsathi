# Managed ride pilot

The managed marketplace supports free, scheduled Pune rides between driver-selected pickup and drop-off points. Drivers with submitted vehicle details can publish a route and passengers can request seats or see when vehicle review is pending. Drivers confirm requests and verify pickup with the passenger's short-lived code. Confirmed passengers can see the most recent driver location during an active ride while the driver has opted in and kept the browser open.

## Before opening

1. Follow the [managed staging setup](managed-staging.md), run database migrations and validate the provider credentials. Use a separate staging project for rehearsals.
2. Arrange the approved licence, registration and insurance review procedure. Store only the private case reference and the three expiry dates in Safar Sathi. Use your approved review process for the documents themselves. Offer review instructions to enrolled drivers before requesting their documents.
3. Verified platform owners receive direct access after Google sign-in. Have each delegated staff member sign in with their own Google account and enroll in TOTP from their profile. A trusted database operator assigns `vehicle_reviewer`, `operations_admin`, or `safety_reviewer` in `platform_roles` using the existing managed account's subject UUID. Reviewers cannot approve their own accounts.
4. Drivers can choose a public meeting location by address, map pin, or coordinates. Staff can still record vetted points with a field inspection reference and expiry for the route comparator.
5. Record the operator’s approval reference when opening the marketplace in **Ride operations**. **Safety operations** controls in-app safety intake separately. Deployment and credential setup leave the marketplace closed until the owner authorizes it.
6. Pilot with an approved small group. Test simultaneous booking requests, late departures, denied GPS, a stale connection, pickup code verification, and suspension on actual staging accounts and devices. Run `pnpm release:check` and complete its remaining gates before public release.

## Controls

- Closing the marketplace stops new publishing, discovery and confirmation. Participants retain access to existing booking details. Review and contact people with affected bookings through the approved operational channel.
- In **Ride operations**, use **Retire a meeting point** when a previously vetted stop becomes unsafe or inaccessible. The app removes it from discovery, cancels scheduled rides that can still start, and sends in-app cancellation notifications to affected drivers and passengers. Follow the safety procedure for any active trips affected.
- Rejecting or revoking vehicle details cancels affected published and active rides, removes their live positions and sends cancellation notices to affected drivers and passengers. Coordinate an active-ride safety response before taking action during a trip.
- Tracking stores one latest location per active ride. Positions stop being returned after 30 seconds without an update. The cleanup removes old records while the service is awake. Explicit stop sharing and ride completion remove the point immediately. Mobile browsers may suspend a background tab. [Geolocation requirements](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition)
- The managed marketplace uses driver-selected endpoints and a single General or community scope. The date browser uses Pune calendar days. Route matching compares optional pickup and drop-off pins against the directed route and proposes meeting coordinates. Distances to the pins are straight-line estimates. Riders and drivers confirm a safe stop together.
- A route-matched reservation uses capacity only between its proposed pickup and drop-off. Whole-ride requests and bookings created before segment capacity was introduced still reserve the full journey. The driver verifies pickup and marks a passenger dropped off once they exit. The server checks actual onboard capacity before accepting another pickup.
- Accounts can opt in to sharing a phone number for confirmed upcoming or active rides. Numbers appear only in the relevant rider or driver view. Removing a number from Profile stops future display of that number.
