# Threat model and privacy inventory

This inventory describes the development fixture profile. The [README’s website guide section](../README.md#website-guide) points to the current pilot’s privacy and recovery controls.

| Boundary | Current handling | Pilot work |
| --- | --- | --- |
| Session forgery and replay | Signed, expiring local fixture cookie. Same-origin JSON mutation check. | Supabase-managed revocation and rotation, MFA, role review and sensitive operation reauthorization |
| Cross-community reads | Approved scope or ownership required for private ride access. | Add membership removal and restrictions; verify consistency across discovery, history, exports and subscriptions |
| Invitation theft | High-entropy derived code, digest storage, expiry, revocation and transaction-locked use count. | Rate limits at more than one identity boundary, verification and audit retention |
| Seat abuse | Server-controlled eligibility, segment arithmetic, idempotency, shared transaction lock. | Resource reservations, exclusion constraints, cancellation policy, quotas and independent race verification |
| User content | Zod constraints, SQL parameters and React-rendered text. | Production CSP and dependency review, structured security metrics, report and block workflows |
| Provider outage | Local fixture graph is independent of the optional basemap. | Durable quota reservations, timeout and coverage verification, readiness and degraded-state runbooks |
| Sensitive evidence and live location | Fixture data contains neither government documents nor collected GPS. | Private storage, least-privilege access, upload validation, retention, consent and deletion controls |

The fixture database stores fictional profile names, communities, code digests, ordered stop keys, scheduled timestamps, seat counts, booking states, idempotency responses and aggregate event IDs. Local signed cookies store the fictional actor ID and expiration. Opening the street map connects to the OpenFreeMap tile service. Keep the local database and key out of version control.

The local fixture session gives any user with access to the local site a choice of fixture actors. Use loopback-only access and a disposable database. Do not use fixture identity for pilot or production systems.
