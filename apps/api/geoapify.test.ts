import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { migrate, openDatabase, type Database } from './db.ts';
import { Geoapify } from './geoapify.ts';

let db: Database;
before(async () => { db = await openDatabase(); await migrate(db); });
after(async () => { await db?.close(); });

test('normalizes Geoapify coordinates and only accepts closely snapped route waypoints', async () => {
  let distant = false;
  const geo = new Geoapify(db, 'synthetic-key', async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.geoapify.com');
    if (url.pathname.includes('autocomplete')) {
      return Response.json({ features: [{ properties: { place_id: 'p2', formatted: 'Pune stop', lon: 73.8, lat: 18.54 } },
        { properties: { place_id: 'p3', formatted: 'Other city', lon: 72.8, lat: 18.54 } }] });
    }
    assert.equal(url.searchParams.get('waypoints'), '18.54,73.8|18.55,73.81');
    return Response.json({ features: [{ geometry: { type: 'MultiLineString', coordinates: [[[73.8,18.54],[73.81,18.55]]] },
      properties: { mode: 'drive', distance_units: 'meters', distance: 1400.5, time: 233.1, legs: [{ distance: 1400.5, time: 233.1 }],
        waypoints: [{ location: [distant ? 73.9 : 73.8,18.54], original_index: 0 }, { location: [73.81,18.55], original_index: 1 }] } }] });
  });
  assert.equal((await geo.autocomplete('route-test', 'station')).length, 1);
  const router = geo.router('route-test');
  assert.equal((await router.route([[73.8,18.54],[73.81,18.55]], 'drive'))?.seconds, 234);
  distant = true;
  assert.equal(await router.route([[73.8,18.54],[73.81,18.55]], 'drive'), null);
});
