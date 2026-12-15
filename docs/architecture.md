# Architecture

This document describes the development fixture marketplace. The [README’s website guide section](../README.md#website-guide) points to the hosted pilot architecture, and the [capacity case study](segment-capacity.md) explains current managed reservations.

React and Vite serve the mobile-responsive marketplace. NestJS exposes the same-origin fixture API and serves the built SPA. Shared Zod input contracts protect command boundaries. Transactional repositories use PostgreSQL SQL through local PGlite or a node-postgres pool. The map separates the illustrated fixture from the optional MapLibre basemap.

```mermaid
erDiagram
  PEOPLE ||--o{ RIDES : drives
  PEOPLE ||--o{ MEMBERSHIPS : holds
  COMMUNITIES ||--o{ MEMBERSHIPS : authorizes
  COMMUNITIES ||--o{ INVITES : issues
  COMMUNITIES ||--o{ RIDE_SCOPES : exposes
  RIDES ||--o{ RIDE_SCOPES : shares
  RIDES ||--o{ OFFERS : receives
  PEOPLE ||--o{ OFFERS : requests
  OFFERS ||--o| BOOKINGS : confirms
  PEOPLE ||--o{ COMMANDS : retries
```

## Search and booking

A directed Dijkstra fixture path produces ordered stop occurrences. Search selects at most 40 eligible published rides over the following 24 hours and projects the requested pickup and drop onto existing ordered stops. It checks capacity over each segment and returns chronological matches. Search beyond the first batch is marked partial. Walking, detour insertion and real provider estimates remain open requirements.

The passenger request records the passenger’s acceptance of the exact stop pair and times. Driver acceptance checks visibility, departure, expiration, overlapping actor journeys and segment capacity in one transaction. A confirmed booking and its outbox event commit together. Canceling releases occupancy without changing other passengers’ stopping points.

```mermaid
sequenceDiagram
  participant P as Passenger
  participant A as Marketplace API
  participant D as Driver
  participant DB as PostgreSQL
  P->>A: Search desired segment
  A-->>P: Eligible fixed-route options
  P->>A: Request exact segment with command key
  A->>DB: Save request and passenger consent
  A-->>D: Request visible in inbox
  D->>A: Accept with command key
  A->>DB: Lock, check scope, time and seats, then commit booking
  A-->>D: Confirmed booking
  P->>A: Refresh My rides
  A-->>P: Confirmation from database
```

## Invitation flow

Community owners create invitations with a use limit and seven-day expiry. The server derives the code from a random UUID and a local HMAC key. The database stores the code digest. Redemption checks expiry, revocation and remaining uses under the same transaction lock as membership approval. Repeated approval for an existing member leaves remaining uses intact.

## Current trust boundary

The fixture API requires development mode, an exact same-origin action or an allowed default loopback origin, and an HttpOnly signed fixture session for private operations. The database gets parameterized queries. A shared row lock serializes marketplace commands and protects correctness at fixture scale. This lock, the local session and the outbox without a dispatcher are checkpoint decisions. The pilot requires resource-specific locks, exclusion constraints, managed identity, entity-level rate limits, role controls and durable delivery.
