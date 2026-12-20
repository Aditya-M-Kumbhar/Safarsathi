# Connect ridensync.in

Keep the existing Render service and database. Complete the following steps in order, with the same accounts that manage the current deployment.

## 1. Render and DNS

1. Open the existing [Render service](https://dashboard.render.com/web/srv-dcg1hrcs728c73bs96mg). Go to Settings, Custom Domains, and add `ridensync.in`. Render also associates `www.ridensync.in` and redirects it to the root.
2. In the DNS management page for the domain, replace conflicting web-hosting records for `@` and `www` with the records below. Keep unrelated MX and TXT records. Remove conflicting AAAA records and any parking or forwarding settings for these two hosts.

| Type | Name/host | Value |
|---|---|---|
| A | `@` | `216.24.57.1` |
| CNAME | `www` | `safar-sathi-iqtm.onrender.com` |

If using Cloudflare, use two CNAME records (`@` and `www`) pointing to `safar-sathi-iqtm.onrender.com`, set both to DNS only, and choose Full encryption. If your DNS provider supports ALIAS or ANAME at the apex, that can be used in place of the A record. Follow the target shown in the Render dashboard and [Render's DNS documentation](https://render.com/docs/configure-other-dns).

3. Return to Render and verify the domains. Wait until both DNS verification and HTTPS certificates are ready. Open `https://ridensync.in` and `https://www.ridensync.in`. The website should load and `www` should redirect to the root. Keep the existing `onrender.com` subdomain enabled for older links and the Android app.

## 2. Supabase authentication

1. Open the existing [Supabase URL Configuration](https://supabase.com/dashboard/project/qdbngbhektkpstdqxdtz/auth/url-configuration).
2. Add `https://ridensync.in/api/v1/auth/callback` to Redirect URLs. Retain `https://safar-sathi-iqtm.onrender.com/api/v1/auth/callback` during the migration.
3. Set Site URL to `https://ridensync.in` and save. Keep the Google provider, project URL, database connection and credentials as configured. [Supabase redirect URL guide](https://supabase.com/docs/guides/auth/redirect-urls).

## 3. Google Auth Platform

1. Use the existing project and Web application OAuth client in [Google Cloud Console](https://console.cloud.google.com/auth/clients?project=safar-sathi-517715). Add `https://ridensync.in` to Authorized JavaScript origins. Keep the existing Supabase callback `https://qdbngbhektkpstdqxdtz.supabase.co/auth/v1/callback` in Authorized redirect URIs. Supabase handles Google OAuth, then forwards the session to the website callback. [Google provider configuration](https://supabase.com/docs/guides/auth/social-sign-in/auth-google).
2. Open [Search Console](https://search.google.com/search-console), add a Domain property `ridensync.in`, and copy Google's unique TXT verification value into your DNS settings for host `@`. Verify ownership with the Google account associated with the OAuth project. Keep the TXT record.
3. On [Branding](https://console.cloud.google.com/auth/branding?project=safar-sathi-517715), set App name `RideNSync`, use the logo, select `ridensyncofficial@gmail.com` if it is an available support address, and add `ridensync.in` under Authorized domains. Enter the homepage `https://ridensync.in`, privacy `https://ridensync.in/privacy`, and terms `https://ridensync.in/terms`. Save and complete Google's branding verification and publishing if prompted. Keep Audience external and published when Google permits it. [Brand verification guide](https://developers.google.com/identity/verification/authentication-verification).

## 4. Switch the website origin

After the HTTPS certificate and Supabase redirect are ready, open Render's Environment tab. Set only `PUBLIC_APP_URL=https://ridensync.in`. Save and redeploy. The server generates OAuth callbacks and validates POST origins using this value, so it must contain exactly the domain origin. Keep all other existing configuration and secrets.

The legacy Render website links redirect to the new origin after this change. API and Android Digital Asset Links endpoints remain available on the Render hostname. The new Android package trusts both origins. Browser cookies are origin-bound, so existing users sign in again on the new domain. Their accounts, rides and bookings are stored in the same database.

## 5. Verify and recover

Open `https://ridensync.in/api/v1/ready` and confirm `{"ready":true}`. Check homepage, privacy, terms, login in a private browser, account rides, route search, and the signed APK. Open `https://ridensync.in/.well-known/assetlinks.json` and confirm it returns the Android association JSON. Open the legacy Render homepage and confirm it redirects to the new origin. Do this during a quiet period because users may need to reauthenticate.

If the new origin fails, restore `PUBLIC_APP_URL=https://safar-sathi-iqtm.onrender.com`, redeploy, and restore the Supabase Site URL to the legacy origin while retaining its exact callback in the allowlist.
