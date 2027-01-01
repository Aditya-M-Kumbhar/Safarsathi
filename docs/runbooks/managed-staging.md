# Managed staging setup

Use a separate Supabase project and database for the managed profile. Safar Sathi never loads demo identities in this profile. The instance records the profile at first startup and refuses to switch a database between fixture, pilot, and production environments.

1. Enable Google under Supabase Authentication > Sign In / Providers. Add the Supabase Google callback shown in its dashboard as an authorized Google OAuth redirect URI. Set the Supabase Site URL to the exact hosted app origin and allowlist `https://your-app.example/api/v1/auth/callback`. The fixed callback uses a signed HttpOnly cookie for its one-use PKCE attempt. Use a current asymmetric ES256 or RS256 signing key and a Supabase publishable key. Set only the necessary OAuth test users until approval.
2. Use authenticated PostgreSQL with `sslmode=verify-full` and a trusted certificate chain. Use a privileged migration account for `pnpm db:migrate` and a separate runtime account with usage on the application schema and DML on app-owned tables only. Revoke implicit application-table access from public client roles. Use a session pooler where the host requires IPv4.
3. Add the variables from `.env.example` through the service dashboard. Generate three distinct 32-byte keys with `openssl rand -hex 32`. Never send or commit keys. Use a dedicated Geoapify project and confirm its quota, geographic conditions, and applicable attribution and caching terms.
4. Use the repository's `render.yaml` to create a manually deployed pilot Web Service, or create a Docker Web Service pointing at the root Dockerfile. Use `APP_ENV=pilot`, `HOST=0.0.0.0`, and the exact HTTPS `PUBLIC_APP_URL`. Use `/api/v1/ready` for the health check. Run migrations before deployment from an isolated environment. Leave `TRUST_PROXY_HOPS=0` unless the app is reachable exclusively through one trusted reverse proxy whose forwarding behavior has been verified.
5. Run `pnpm config:check`, `pnpm db:migrate`, and `pnpm deployment:check` with the staging environment set. The preflight checks the migrated database, Google provider settings, signing keys, map style, and sample Geoapify responses. Use a staging account to complete real Google consent, cancel, wrong-browser callback, refresh and sign-out tests. Verify known Pune addresses and walking routes before entering vetted meeting points. Run `pnpm release:check` separately for the public booking gate.

## Configuration to collect

| Setting | Source |
| --- | --- |
| `GEOAPIFY_API_KEY` | Create a project in [Geoapify MyProjects](https://myprojects.geoapify.com/), then copy its server-side key from **API keys**. A single key serves autocomplete and routing. The free plan advertises 3,000 daily credits and requires attribution. [Geoapify pricing](https://www.geoapify.com/pricing/) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Open the Supabase project's **Connect** dialog or **Settings → API Keys**. Use the project HTTPS URL and the publishable key. [Supabase keys](https://supabase.com/docs/guides/getting-started/api-keys) |
| Google OAuth client ID and secret | Create a **Web application** OAuth client in [Google Cloud](https://console.cloud.google.com/apis/credentials). Use the callback from Supabase's Google provider settings. Paste the values into Supabase's Google provider settings. [Provider setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) |
| `DATABASE_URL`, `DATABASE_MIGRATION_URL` | Use the project database connection details from Supabase **Connect**. Supply a restricted runtime account and a separate migration account with verified TLS. Keep the migration URL out of the web service configuration. |
| `SESSION_ENCRYPTION_KEY`, `INVITE_HMAC_KEY`, `CSRF_SECRET` | Run `openssl rand -hex 32` separately for each setting. |
| `PUBLIC_APP_URL` | The exact HTTPS origin assigned by the host. |

OpenFreeMap supplies the basemap without a key. Typed search runs over a separately bounded server-side quota, including before sign-in. The service never forwards its Geoapify key to the browser. [OpenFreeMap](https://openfreemap.org/)

The default Geoapify budget is 2,400 credits per UTC day, including at most 1,600 credits for guest autocomplete. Set `GEOAPIFY_DAILY_CREDITS` and `GEOAPIFY_GUEST_DAILY_CREDITS` in Render to match the provider plan and measured demand. Keep the guest limit below the daily limit to reserve credits for signed-in requests. Use the same limits across service instances sharing a database and a provider key. Daily credits do not replace the provider's request-rate limits. [Geoapify pricing and rate limits](https://www.geoapify.com/pricing/)

For separately provisioned Geoapify fallback keys, supply distinct values in `GEOAPIFY_FALLBACK_API_KEY`, `GEOAPIFY_FALLBACK_API_KEY_2`, and `GEOAPIFY_FALLBACK_API_KEY_3` as available. `GEOAPIFY_PRIMARY_DAILY_CREDITS` applies to each key and defaults to 2,990 per UTC day. The explicit overall `GEOAPIFY_DAILY_CREDITS` still takes precedence. With four distinct keys and no explicit override, the app allows up to 11,960 combined credits. A 2,400-credit override can stop ordinary traffic before it reaches the first rollover.

The adapter tracks each key's reservations independently in PostgreSQL. A full key, an upstream quota or credential error, or a transient provider failure can advance to the next configured key. Uncertain requests count conservatively. On the first day of per-key tracking, earlier usage without key attribution counts against each key to protect the limit. For a clean rollover measurement, start with an isolated test project or a fresh UTC quota day. Use the provider account's usage reports to reconcile credits billed by Geoapify.

An explicitly authorized live rollover rehearsal can be enabled with `GEOAPIFY_REHEARSAL_UTC_DAY` set to the approved UTC date. It requires four distinct keys, a 10,000 combined cap and a 2,990 per-key cap. The startup run uses the regular adapter, consumes the remaining daily allowance on public landmark lookups, and records credit totals under `geoapify_rehearsal` in service logs. A database lease allows one runner and lets a restarted service resume from the current daily total. A provider failure ends the run. Leave this variable empty for normal deployments.

## Meeting point operations

The comparator uses currently approved rows in `meeting_points`. An operator must inspect access from the correct side of the street, lawful stopping, walking barriers, and any accessibility concerns before recording coordinates, the evidence reference and the approval expiry. Review and retire unsafe points promptly. The application does not invent approved points. A lack of approved points appears as an empty result with an explanation.

## HTTP capacity checks

Use an isolated staging service and database with representative synthetic ride and booking volumes. Record the deployment revision, service size, instance count and test window. Establish baseline throughput, p95/p99 latency and error rate at low concurrency, then increase concurrency in steps while watching application CPU and database connections. The script tests guest bootstrap and authenticated, dated ride search without map provider calls.

For a local fixture run, use `node scripts/benchmark-http.mjs --requests 1000 --concurrency 1000`. The `--mix health` option measures the HTTP path without a database query. `--mix bootstrap` and `--mix search` measure the two application paths independently.

For hosted staging, supply `--staging` with the exact HTTPS origin, `--revision` with the deployed commit SHA, and `--date` with a date that has visible synthetic rides and available seats. Set `STAGING_LOAD_COOKIES` through local secret handling as one HTTP cookie header per line, each for a distinct enrolled staging test account. The script validates the pilot profile and deployed revision, checks that each session can find a ride, and reports the number of sessions used. Keep those session cookies out of command arguments, logs and git.

## Known scope

Identity verification uses signed access tokens and local account status. Local sign-out revokes the server session and attempts upstream revocation. Upstream-only revocation can take effect by the next token refresh. Staging sign-in, real provider and road evidence are required before a pilot. Real rides and payments are disabled pending remaining prerequisites.

## Safety operations

Only grant delegated `operations_admin` and `safety_reviewer` roles through an approved database administrator to identified managed account IDs. The verified platform owner Google accounts receive direct access. Delegated staff must set up a TOTP authenticator through **Profile** and verify a code in each session before they enter **Safety operations**. Limit the runtime database user's audit access to inserts. Keep intake closed until trained staff and an escalation owner are available. Rehearse intake, least-privilege queue access and closure using synthetic reports before collecting personal information.

The app runs a bounded notification consumer while the web service is awake. To investigate a failed delivery, inspect failed outbox records by event ID and type, repair the event handling issue and requeue the affected record with an audited operations change. A sleeping service does not dispatch background events. [Supabase TOTP MFA](https://supabase.com/docs/guides/auth/auth-mfa/totp) · [India emergency response information](https://www.mha.gov.in/emergency-response-support-system-erss)

[Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [Supabase PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow) · [Geoapify Routing API](https://apidocs.geoapify.com/docs/routing/) · [Render Docker deployment](https://render.com/docs/docker)
