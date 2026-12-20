# RideNSync presentation refresh

- User-supplied logo and wordmark, navy accent, neutral surfaces, Manrope, and Phosphor icons across the website and install metadata.
- Map-first desktop layout and mobile journey sheet with three positions, keyboard and tap alternatives, compact address controls, country chip, clearer results and search feedback.
- Updated public contact link and support email. The existing ride publishing, searching, booking, pricing, verification, navigation, and privacy rules were preserved during the presentation pass. The new mobile sheet uses local presentation state. A swap control is intentionally absent from forms that did not previously support swapping endpoints.
- The separate fleet traffic enhancement adds an opt-in-to-active-tracking data pipeline, aggregate road observations, and traffic-adjusted ETAs. See [fleet traffic](docs/runbooks/fleet-traffic.md) for implementation details and deployment limits.
- Mobile performance update keeps the map canvas at a fixed size while the sheet moves. Pointer movement is batched into animation frames and changes only the sheet transform, with one camera adjustment at the selected snap position. Mobile map rendering uses a capped pixel ratio. Contact is directly accessible from the header and the support email is shown in the footer and profile.
- Restored the detailed configured map style, including Liberty's local points-of-interest and transit labels, while retaining the mobile rendering optimizations.
