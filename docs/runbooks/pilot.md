# Pilot readiness

Real-trip startup is blocked at this checkpoint. Use an isolated local or disposable test database for fixture verification.

## Intended deployment sequence

1. Implement managed Supabase authentication, separate migration and runtime credentials, operator launch policy and a restricted geographic service area.
2. Verify Geoapify routes and pedestrian paths in Pune, account quota limits, permitted caching and OpenFreeMap attribution.
3. Pass verification, emergency and incident response, device tracking, privacy and legal/insurance reviews. Run a staging restore and the field acceptance plan in the brief.
4. Configure CI-approved database migrations against the staging project. Create an owner-approved Render Docker service with a bounded database pool and same-origin HTTPS. Validate the deployment with synthetic staging users and confirm the current plan terms before approving real trips.
5. Enforce release gates before inviting real participants.

Render free instances can spin down after inactivity. Timely live safety support and durable background processing require an appropriate infrastructure and staffing review. [Render free service documentation](https://render.com/docs/free)

The Geoapify key, Supabase key material and owner-generated secrets belong in service configuration. Obtain provider credentials in the intended project, use the least privilege available, and keep signing material out of Git. Review the current provider instructions during staging. [Supabase Google Auth](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [Geoapify routing documentation](https://apidocs.geoapify.com/docs/routing/routing/) · [OpenFreeMap](https://openfreemap.org/)

## Local recovery

If startup fails, check the listening port and run `pnpm config:check`. Before changing a local data directory, stop the app and preserve the old directory. Set `LOCAL_DATA_DIR` to a different empty path for a fresh fixture database. Run production backup and restore drills against isolated PostgreSQL and private object storage before pilot approval.
