import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { configuration } from './config.ts';
import { migrate, openDatabase, type Database } from './db.ts';
import { verifyDeployment } from './deployment.ts';

let db: Database;
before(async () => { db = await openDatabase(); await migrate(db); });
after(async () => { await db?.close(); });

test('deployment preflight verifies the configured services and stops when Google is disabled', async () => {
  const settings = configuration({
    APP_ENV: 'pilot', PUBLIC_APP_URL: 'https://pilot.example', DATABASE_URL: 'postgres://db/test?sslmode=verify-full',
    SUPABASE_URL: 'https://project.example', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic', GEOAPIFY_API_KEY: 'synthetic',
    SESSION_ENCRYPTION_KEY: 'a'.repeat(64), INVITE_HMAC_KEY: 'b'.repeat(64), CSRF_SECRET: 'c'.repeat(64),
  });
  assert.ok(settings.identity);
  const calls: string[] = [];
  let google = true;
  const transport: typeof fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname.endsWith('/settings')) return Response.json({ external: { google } });
    if (url.pathname.endsWith('/jwks.json')) return Response.json({ keys: [{ kty: 'EC', crv: 'P-256', alg: 'ES256' }] });
    if (url.pathname.startsWith('/styles')) return Response.json({ version: 8, sources: { tiles: {} } });
    if (url.pathname.endsWith('/autocomplete')) return Response.json({ features: [{ properties: { place_id: 'synthetic', formatted: 'Pune sample', lon: 73.85, lat: 18.52 } }] });
    const points = [[73.85413,18.52114],[73.85592,18.53002]];
    return Response.json({ features: [{
      geometry: { type: 'MultiLineString', coordinates: [points] },
      properties: { mode: 'drive', distance_units: 'meters', distance: 1500, time: 220, legs: [{ distance: 1500, time: 220 }],
        waypoints: points.map((location, original_index) => ({ location, original_index })) },
    }] });
  };
  await verifyDeployment(settings, db, transport);
  assert.equal(calls.length, 5);
  calls.length = 0;
  google = false;
  await assert.rejects(verifyDeployment(settings, db, transport), /Enable the Google/);
  assert.deepEqual(calls, ['/auth/v1/settings']);
});
