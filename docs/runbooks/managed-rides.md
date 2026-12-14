# Managed ride pilot

The managed marketplace supports free, scheduled Pune rides between vetted pickup and drop-off points. Drivers publish a route, passengers request seats, and drivers confirm requests. Drivers verify pickup with the passenger's short-lived code. Confirmed passengers can see the most recent driver location during an active ride while the driver has opted in and kept the browser open.

## Before opening

1. Follow the [managed staging setup](managed-staging.md), run migration 007 and validate the provider credentials. Use a separate staging project for rehearsals.
2. Arrange the approved licence, registration and insurance review procedure. Store only the private case reference and the three expiry dates in Safar Sathi. Use your approved review process for the documents themselves. Offer review instructions to enrolled drivers before requesting their documents.
3. Have each staff member sign in with their own Google account and enroll in TOTP from their profile. A trusted database operator assigns `vehicle_reviewer`, `operations_admin`, or `safety_reviewer` in `platform_roles` using the existing managed account's subject UUID. Reviewers cannot approve their own accounts.
4. Verify at least two physical meeting points in the field. Use **Profile → Ride operations** to record each point, its field inspection reference and expiry. Publishing and confirming a ride recheck the point approvals and vehicle verification.
5. Assign safety reviewers, rehearse report review and escalation, and approve the transport, insurance and operating policies. Set staffed intake availability in **Safety operations**. Record the approval reference when opening the marketplace in **Ride operations**. Deployment and credential setup leave the marketplace closed.
6. Pilot with an approved small group. Test simultaneous booking requests, late departures, denied GPS, a stale connection, pickup code verification, and suspension on actual staging accounts and devices. Run `pnpm release:check` and complete its remaining gates before public release.

## Controls

- Closing either marketplace intake or staffed safety intake stops new publishing, discovery and confirmation. Reopening safety intake requires a separate decision to reopen the marketplace in **Ride operations**. Participants retain access to existing booking details. Review and contact people with affected bookings through the approved operational channel.
- In **Ride operations**, use **Retire a meeting point** when a previously approved stop becomes unsafe or inaccessible. The app removes it from discovery, cancels scheduled rides that can still start, and sends in-app cancellation notifications to affected drivers and passengers. If the screen reports active rides, follow the staffed safety procedure for those trips. The marketplace closes if fewer than two approved points remain.
- Revoking vehicle verification cancels affected published and active rides, removes their live positions and sends cancellation notices to affected passengers. Coordinate an active-ride safety response through the staffed procedure before taking action during a trip.
- Tracking stores one latest location per active ride. Positions stop being returned after 30 seconds without an update. The cleanup removes old records while the service is awake. Explicit stop sharing and ride completion remove the point immediately. Mobile browsers may suspend a background tab. [Geolocation requirements](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition)
- The first managed marketplace uses whole rides with fixed, vetted endpoints and a single General or community scope. Flexible matching previews remain in the planner. Native background tracking, paid rides, and application document uploads remain outside this pilot workflow.
