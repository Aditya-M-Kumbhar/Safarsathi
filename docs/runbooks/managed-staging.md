# Managed staging setup

Use a separate Supabase project and database for the managed profile. Safar Sathi never loads demo identities in this profile. The instance records the profile at first startup and refuses to switch a database between fixture, pilot, and production environments.

1. Enable Google under Supabase Authentication > Sign In / Providers. Add the Supabase Google callback shown in its dashboard as an authorized Google OAuth redirect URI. Set the Supabase Site URL to the exact hosted app origin and allowlist `https://your-app.example/api/v1/auth/callback`. The fixed callback uses a signed HttpOnly cookie for its one-use PKCE attempt. Use a current asymmetric ES256 or RS256 signing key and a Supabase publishable key. Set only the necessary OAuth test users until approval.
2. Use authenticated PostgreSQL with `sslmode=verify-full` and a trusted certificate chain. Use a privileged migration account for `pnpm db:migrate` and a separate runtime account with usage on the application schema and DML on app-owned tables only. Revoke implicit application-table access from public client roles. Use a session pooler where the host requires IPv4.
3. Add the variables from `.env.example` through the service dashboard. Generate three distinct 32-byte keys with `openssl rand -hex 32`. Never send or commit keys. Use a dedicated Geoapify project and confirm its quota, geographic conditions, and applicable attribution and caching terms.
4. Build the repository Dockerfile on an owner-approved Render service and use `APP_ENV=pilot`, `HOST=0.0.0.0`, and the exact HTTPS `PUBLIC_APP_URL`. Configure the health check on `/api/v1/ready`. Set approved migrations to run outside startup. Keep booking approval closed. The managed mode supports sign-in and route planning.
5. Run the real Google consent, cancel, wrong-browser callback, refresh and sign-out scenarios using a staging test account. Verify a few known Pune addresses and walking routes. Assess the local service terms and record evidence before adding any vetted meeting-point records.

## Meeting point operations

The comparator uses currently approved rows in `meeting_points`. An operator must inspect access from the correct side of the street, lawful stopping, walking barriers, and any accessibility concerns before recording coordinates, the evidence reference and the approval expiry. Review and retire unsafe points promptly. The application does not invent approved points. A lack of approved points appears as an empty result with an explanation.

## Known scope

Identity verification uses signed access tokens and local account status. Local sign-out revokes the server session and attempts upstream revocation. Upstream-only revocation can take effect by the next token refresh. Staging sign-in, real provider and road evidence are required before a pilot. Real rides and payments are disabled pending remaining prerequisites.

## Safety operations

Only grant `operations_admin` and `safety_reviewer` through an approved database administrator to identified managed account IDs. Staff must set up a TOTP authenticator through **Profile** and verify a code in each session before they enter **Safety operations**. Limit the runtime database user's audit access to inserts. Keep intake closed until trained staff and an escalation owner are available. Rehearse intake, least-privilege queue access and closure using synthetic reports before collecting personal information.

The app runs a bounded notification consumer while the web service is awake. To investigate a failed delivery, inspect failed outbox records by event ID and type, repair the event handling issue and requeue the affected record with an audited operations change. A sleeping service does not dispatch background events. [Supabase TOTP MFA](https://supabase.com/docs/guides/auth/auth-mfa/totp) · [India emergency response information](https://www.mha.gov.in/emergency-response-support-system-erss)

[Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [Supabase PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow) · [Geoapify Routing API](https://apidocs.geoapify.com/docs/routing/) · [Render Docker deployment](https://render.com/docs/docker)
