import { after, before, test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { configuration } from './config.ts';
import { migrate, openDatabase, type Database } from './db.ts';
import { Geoapify } from './geoapify.ts';
import { rehearseGeoapify } from './geoapify-rehearsal.ts';

let db: Database;
before(async () => { db = await openDatabase(); await migrate(db); });
after(async () => { await db?.close(); });

test('normalizes Geoapify coordinates and only accepts closely snapped route waypoints', async () => {
  let distant = false;
  const geo = new Geoapify(db, 'synthetic-key', async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'api.geoapify.com');
    if (url.pathname.includes('autocomplete')) {
      assert.equal(url.searchParams.get('filter'),'countrycode:us');
      assert.equal(url.searchParams.get('bias'),null);
      return Response.json({ features: [{ properties: { place_id: 'p2', formatted: 'Pune stop', lon: 73.8, lat: 18.54,country_code:'in' } },
        { properties: { place_id: 'p3', formatted: 'Washington, DC', lon: -77.037, lat: 38.9,country_code:'us' } }] });
    }
    assert.equal(url.searchParams.get('traffic'),'approximated');
    assert.equal(url.searchParams.get('waypoints'), '18.54,73.8|18.55,73.81');
    return Response.json({ features: [{ geometry: { type: 'MultiLineString', coordinates: [[[73.8,18.54],[73.81,18.55]]] },
      properties: { mode: 'drive', distance_units: 'meters', distance: 1400.5, time: 233.1, legs: [{ distance: 1400.5, time: 233.1 }],
        waypoints: [{ location: [distant ? 73.9 : 73.8,18.54], original_index: 0 }, { location: [73.81,18.55], original_index: 1 }] } }] });
  });
  assert.deepEqual((await geo.autocomplete('route-test', 'station','us')).map(place => place.point),
    [[-77.037,38.9]]);
  const router = geo.router('route-test');
  assert.equal((await router.route([[73.8,18.54],[73.81,18.55]], 'drive'))?.seconds, 234);
  distant = true;
  assert.equal(await router.route([[73.8,18.54],[73.81,18.55]], 'drive'), null);
});

test('accepts the road near a city centre and rejects a distant road endpoint', async () => {
  let snappedLatitude = 40.71315;
  const geo = new Geoapify(db,'synthetic-key',async () => Response.json({ features:[{
    geometry:{ type:'MultiLineString',coordinates:[[[-74.006,snappedLatitude],[-71.0589,42.36054]]] },
    properties:{ mode:'drive',distance_units:'meters',distance:347849,time:13901.224,legs:[{ distance:347849,time:13901.224 }],
      waypoints:[{ location:[-74.006,40.7128],original_index:0 },{ location:[-71.0589,42.3601],original_index:1 }] },
  }] }));
  const router = geo.router('city-centre-test');
  assert.equal((await router.route([[-74.006,40.7128],[-71.0589,42.3601]],'drive'))?.metres,347849);
  snappedLatitude=40.72;
  assert.equal(await router.route([[-74.006,40.7128],[-71.0589,42.3601]],'drive'),null);
});

test('reverse geocoding labels a nearby meeting point without moving its coordinates',async()=>{
  let longitude=73.8002;
  const geo=new Geoapify(db,'synthetic-key',async input=>{
    const url=new URL(String(input));
    assert.equal(url.pathname,'/v1/geocode/reverse');
    assert.equal(url.searchParams.get('lon'),'73.8');
    assert.equal(url.searchParams.get('lat'),'18.54');
    return Response.json({features:[{properties:{place_id:'stop',formatted:'Public crossing, Pune',lon:longitude,lat:18.54,country_code:'in'}}]});
  });
  assert.equal(await geo.nearbyLabel('landmark-test',[73.8,18.54]),'Near Public crossing, Pune');
  longitude=74;
  assert.equal(await geo.nearbyLabel('landmark-test',[73.8,18.54]),undefined);
});

test('Geoapify budget is atomic across instances and preserves credits for signed-in requests', async () => {
  await db.exec('DELETE FROM route_credits');
  const { geoBudget } = configuration({ GEOAPIFY_DAILY_CREDITS: '3', GEOAPIFY_GUEST_DAILY_CREDITS: '1' });
  assert.throws(() => configuration({ GEOAPIFY_DAILY_CREDITS: '1' }), /leave credits/);
  assert.throws(() => configuration({ GEOAPIFY_DAILY_CREDITS: '3.5' }), /whole number/);
  let calls = 0;
  const transport = async () => { calls++; return Response.json({ features: [] }); };
  const first = new Geoapify(db, 'synthetic-key', transport, geoBudget);
  const second = new Geoapify(db, 'synthetic-key', transport, geoBudget);
  const guests = await Promise.allSettled([first.autocomplete('guest:a', 'station'), second.autocomplete('guest:b', 'station')]);
  assert.equal(guests.filter(result => result.status === 'fulfilled').length, 1);
  assert.ok(guests.some(result => result.status === 'rejected' && result.reason.status === 429));
  assert.deepEqual(await second.autocomplete('member:a', 'station'), []);
  assert.deepEqual(await first.autocomplete('member:b', 'station'), []);
  await assert.rejects(second.autocomplete('member:c', 'station'), { status: 429 });
  assert.equal(calls, 3);
});

test('20 simultaneous searches wait for paced provider slots and consume exactly 20 credits', async context => {
  await db.exec('DELETE FROM route_credits');
  const calls: number[] = [];
  const geo = new Geoapify(db, 'synthetic-key', async () => {
    calls.push(performance.now());
    return Response.json({ features: [] });
  }, { daily: 20, guestDaily: 10 });
  const started = performance.now();
  const times = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
    await geo.autocomplete(`fixture-burst:${index}`, 'station');
    return performance.now() - started;
  }));
  assert.equal(calls.length, 20);
  for (let index = 5; index < calls.length; index++) assert.ok(calls[index] - calls[index - 5] >= 1000);
  await assert.rejects(geo.autocomplete('fixture-over-cap', 'station'), { status: 429 });
  assert.equal(calls.length, 20);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='day'")).rows[0].used, 20);
  times.sort((a, b) => a - b);
  context.diagnostic(`20/20 completed, last response ${Math.round(times[19])} ms, p95 ${Math.round(times[18])} ms`);
});

test('a full wait queue rejects excess requests before reserving credits', async () => {
  await db.exec('DELETE FROM route_credits');
  let calls = 0;
  let complete!: () => void;
  const hold = new Promise<void>(resolve => { complete = resolve; });
  const geo = new Geoapify(db, 'synthetic-key', async () => {
    calls++;
    await hold;
    return Response.json({ features: [] });
  }, { daily: 1, guestDaily: 0 });
  const pending = Array.from({ length: 29 }, (_, index) => geo.autocomplete(`fixture-overload:${index}`, 'station'));
  const results = Promise.allSettled(pending);
  try {
    await assert.rejects(geo.autocomplete('fixture-overflow', 'station'), { status: 429 });
  } finally { complete(); }
  assert.equal((await results).filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(calls, 1);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='day'")).rows[0].used, 1);
});

test('provider throttling pauses calls and recovers after the cooldown', async ({ mock }) => {
  await db.exec('DELETE FROM route_credits');
  mock.timers.enable({ apis: ['Date'] });
  let calls = 0;
  const geo = new Geoapify(db, 'synthetic-key', async () => ++calls === 1
    ? new Response(null, { status: 429 }) : Response.json({ features: [] }));
  await assert.rejects(geo.autocomplete('member', 'station'), { status: 503 });
  await assert.rejects(geo.autocomplete('member', 'station'), { status: 503 });
  assert.equal(calls, 1);
  mock.timers.tick(31000);
  assert.deepEqual(await geo.autocomplete('member', 'station'), []);
  assert.equal(calls, 2);
});

test('switches keys when each independent Geoapify budget is exhausted', async () => {
  await db.exec('DELETE FROM route_credits');
  const twoKeyConfig = configuration({ GEOAPIFY_FALLBACK_API_KEY: 'fallback-key' });
  assert.equal(twoKeyConfig.geoBudget.primaryDaily, 2990);
  assert.equal(twoKeyConfig.geoBudget.daily, 5980);
  const threeKeyConfig = configuration({
    GEOAPIFY_FALLBACK_API_KEY: 'fallback-key-1',
    GEOAPIFY_FALLBACK_API_KEY_2: 'fallback-key-2',
  });
  assert.equal(threeKeyConfig.geoBudget.daily, 8970);
  const fourKeyConfig = configuration({
    GEOAPIFY_FALLBACK_API_KEY: 'fallback-key-1',
    GEOAPIFY_FALLBACK_API_KEY_2: 'fallback-key-2',
    GEOAPIFY_FALLBACK_API_KEY_3: 'fallback-key-3',
  });
  assert.equal(fourKeyConfig.geoBudget.daily, 11960);
  assert.equal(fourKeyConfig.geoBudget.guestDaily, 6400);
  assert.equal(configuration({ GEOAPIFY_API_KEY:'primary', GEOAPIFY_FALLBACK_API_KEY:' primary ',
    GEOAPIFY_FALLBACK_API_KEY_2:'backup', GEOAPIFY_FALLBACK_API_KEY_3:'backup' }).geoBudget.daily, 5980);
  const { geoBudget, geoFallbackKeys } = configuration({
    GEOAPIFY_FALLBACK_API_KEY: 'fallback-key-1',
    GEOAPIFY_FALLBACK_API_KEY_2: 'fallback-key-2',
    GEOAPIFY_FALLBACK_API_KEY_3: 'fallback-key-3',
    GEOAPIFY_PRIMARY_DAILY_CREDITS: '2',
    GEOAPIFY_DAILY_CREDITS: '8',
    GEOAPIFY_GUEST_DAILY_CREDITS: '1',
  });
  const usedKeys: string[] = [];
  const geo = new Geoapify(db, 'primary-key', async input => {
    usedKeys.push(new URL(String(input)).searchParams.get('apiKey')!);
    return Response.json({ features: [] });
  }, geoBudget, geoFallbackKeys);
  for (let i = 1; i <= 8; i++) {
    await geo.autocomplete(`member:${i}`, 'a');
  }
  assert.deepEqual(usedKeys, [
    'primary-key', 'primary-key',
    'fallback-key-1', 'fallback-key-1',
    'fallback-key-2', 'fallback-key-2',
    'fallback-key-3', 'fallback-key-3',
  ]);
});

test('concurrent requests and restarted adapters stop at exactly 2,990 credits per key', async () => {
  await db.exec('DELETE FROM route_credits');
  const keys = ['fixture-primary', 'fixture-fallback-1', 'fixture-fallback-2'];
  const scopes = keys.map(key => 'geoapify-key:' + createHash('sha256').update(key).digest('hex'));
  await db.query(`INSERT INTO route_credits(window_scope,window_start,used)
    SELECT scope,date_trunc('day',statement_timestamp(),'UTC'),2989 FROM unnest($1::text[]) AS scope`, [scopes]);
  const used: string[] = [];
  const adapter = (primary: string, backups: string[]) => new Geoapify(db, primary, async input => {
    used.push(new URL(String(input)).searchParams.get('apiKey')!);
    return Response.json({features:[]});
  }, {daily:8970,guestDaily:6400,primaryDaily:2990}, backups);
  const first = adapter(keys[0], keys.slice(1));
  const second = adapter(keys[0], [keys[2], keys[1]]);
  await Promise.all([first.autocomplete('fixture-a','station'), second.autocomplete('fixture-b','station'), first.autocomplete('fixture-c','station')]);
  assert.deepEqual(used.sort(), [...keys].sort());
  await assert.rejects(adapter(keys[0], keys.slice(1)).autocomplete('fixture-restart','station'), {status:429});
  assert.deepEqual((await db.query("SELECT used FROM route_credits WHERE window_scope LIKE 'geoapify-key:%'")).rows.map(row=>row.used), [2990,2990,2990]);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='day'")).rows[0].used, 3);
});

test('early fallback does not overrun the backup key and advances on a provider outage', async () => {
  await db.exec('DELETE FROM route_credits');
  const used: string[] = [];
  const geo = new Geoapify(db, 'primary-key', async input => {
    const key = new URL(String(input)).searchParams.get('apiKey')!;
    used.push(key);
    return key === 'primary-key' ? new Response(null, {status:503}) : Response.json({features:[]});
  }, {daily:6,guestDaily:3,primaryDaily:2}, ['fallback-key-1','fallback-key-2']);
  for (let i=0;i<3;i++) await geo.autocomplete('fixture-rollover', 'station');
  assert.deepEqual(used, ['primary-key','fallback-key-1','fallback-key-1','fallback-key-2']);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='day'")).rows[0].used, 3);
});

test('enabling per-key tracking mid-day carries existing unattributed credits forward', async () => {
  await db.exec('DELETE FROM route_credits');
  await db.exec("INSERT INTO route_credits VALUES ('day',date_trunc('day',statement_timestamp(),'UTC'),2989)");
  const used: string[] = [];
  const geo = new Geoapify(db, 'primary-key', async input => {
    used.push(new URL(String(input)).searchParams.get('apiKey')!);
    return Response.json({features:[]});
  }, {daily:5980,guestDaily:3200,primaryDaily:2990}, ['fallback-key']);
  await geo.autocomplete('fixture-a','station');
  await geo.autocomplete('fixture-b','station');
  await assert.rejects(geo.autocomplete('fixture-c','station'), {status:429});
  assert.deepEqual(used, ['primary-key','fallback-key']);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='day'")).rows[0].used, 2991);
});

test('the dated rehearsal spends only the remaining daily credit and uses the fourth key', async () => {
  await db.exec('DELETE FROM route_credits');
  const keys = ['fixture-primary','fixture-backup-a','fixture-backup-b','fixture-backup-c'];
  const scopes = keys.map(key=>'geoapify-key:'+createHash('sha256').update(key).digest('hex'));
  await db.query(`INSERT INTO route_credits(window_scope,window_start,used)
    SELECT scope,date_trunc('day',statement_timestamp(),'UTC'),used
    FROM unnest($1::text[],$2::int[]) AS credits(scope,used)`,
    [[...scopes,'day','geoapify-opening-balance'],[2990,2990,2990,1029,9999,1]]);
  const used: string[] = [];
  const geo = new Geoapify(db,keys[0],async input=>{
    used.push(new URL(String(input)).searchParams.get('apiKey')!);
    return Response.json({features:[]});
  },{daily:10000,guestDaily:6400,primaryDaily:2990},keys.slice(1));
  const today = new Date().toISOString().slice(0,10);
  await rehearseGeoapify(db,geo,today,()=>true);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='geoapify-rehearsal'")).rows[0].used,1);
  await rehearseGeoapify(db,geo,today,()=>false);
  await rehearseGeoapify(db,geo,today,()=>false);
  assert.deepEqual(used,[keys[3]]);
  assert.equal((await db.query("SELECT used FROM route_credits WHERE window_scope='day'")).rows[0].used,10000);
});

test('cascades across fallback keys when earlier keys return 429 or 403', async () => {
  await db.exec('DELETE FROM route_credits');
  const usedKeys: string[] = [];
  const geo = new Geoapify(db, 'primary-key', async input => {
    const key = new URL(String(input)).searchParams.get('apiKey')!;
    usedKeys.push(key);
    if (key === 'primary-key') return new Response(null, { status: 429 });
    if (key === 'fallback-key-1') return new Response(null, { status: 403 });
    return Response.json({ features: [] });
  }, { daily: 10, guestDaily: 5, primaryDaily: 2990 }, ['fallback-key-1', 'fallback-key-2']);
  assert.deepEqual(await geo.autocomplete('member:1', 'station'), []);
  assert.deepEqual(await geo.autocomplete('member:2', 'station'), []);
  assert.deepEqual(usedKeys, ['primary-key', 'fallback-key-1', 'fallback-key-2', 'fallback-key-2']);
});
