# Reusing seats without overbooking

A driver with one seat can carry one passenger from A to B and another from B to C. A request from A to C competes with both passengers. The application must protect that constraint when several confirmations arrive together and when a driver tries to pick someone up early.

## Reservation and pickup

The server projects pickup and drop-off onto the published route, in the direction the driver will travel. It stores cumulative distances in millimetres. The reserved interval includes pickup and excludes drop-off, so touching intervals can share a seat. Bookings created before the migration and requests for the whole ride occupy its entire length.

To check capacity, the application clips existing bookings to the requested interval, groups boardings and exits by route position, then walks the events in order. The peak occupancy determines the minimum free seats along that interval. This takes O(b log b) time for b overlapping bookings, independent of the route length. Search uses the same interval calculation for matched portions. Whole-ride availability uses a SQL window sweep over the same boundaries.

Confirmation runs under the marketplace transaction lock and a trip row lock. It reads confirmed bookings again inside that transaction. Pending requests hold no seats. Cancelling a confirmed reservation releases its interval. On the road, the same trip row lock serializes pickup and drop-off changes. A valid pickup code can only board the passenger if the vehicle has enough unoccupied seats. A driver records drop-off after a passenger exits, which ends that passenger’s access to live location.

## Reproduce the evidence

```powershell
pnpm test
pnpm test:integration
pnpm benchmark:matching
```

The contention test submits 99 concurrent confirmation attempts against a one-seat trip and expects exactly one booking per adjacent segment. It also exercises a spanning request, cancellation and replacement, and an attempted pickup while the seat is still physically occupied. Two local embedded PostgreSQL runs completed the confirmation batch in 0.87 and 2.07 seconds. CI runs the integration suite against disposable PostgreSQL as well as PGlite. The PostgreSQL connection pool bounds the number of database sessions independently of the number of submitted promises.

One local Windows run of the pure capacity benchmark processed 1,000 checks over a synthetic 30 km route with 99 reservations at 3.631 ms p50, 6.680 ms p95, and 7.071 ms p99. These are timings for an in-process batch. Hosted search latency, field pickup accuracy and sustained marketplace throughput need separate measurements.

## Limits

The global marketplace lock also serializes mutations on unrelated rides. Documented local timings do not establish production capacity. Search proposes geometric meeting points, and the driver and passenger still agree on a safe place to stop. The pilot still needs observed rides, field measurements, and a recovery drill before those outcomes can be reported.
