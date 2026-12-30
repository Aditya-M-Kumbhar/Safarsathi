import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Point, RoadRoute } from '../../packages/contracts/road.ts';
import { analyzeRouteBorders, countryAt } from '../../packages/geo/borders.ts';
import { simplifyLine, simplifyRoute } from '../../packages/geo/simplify.ts';
import { configuration } from './config.ts';
import { migrate, openDatabase } from './db.ts';
import { GoogleRoutesProvider } from './google-routes.ts';
import { DomainError } from './market.ts';
import { collapseRouteLegs, decodePolyline, postgresRoutePersistence, SharedRouteCache, SmartRouter, type RoutingProvider } from './routing.ts';
import { ValhallaRouterProvider } from './valhalla-router.ts';

const IIT_GUWAHATI: Point = [91.6951, 26.1878];
const COEP_PUNE: Point = [73.8565, 18.5293];
const SHILLONG: Point = [91.8933, 25.5788];
const SYLHET_BD: Point = [91.8687, 24.8949];
const BRAHMANBARIA_BD: Point = [91.1993, 24.0429];
const DHAKA_BD: Point = [90.4125, 23.8103];
const KOLKATA: Point = [88.3639, 22.5726];
const SILIGURI: Point = [88.3953, 26.7271];
const KISHANGANJ: Point = [87.9480, 26.1010];
const BIRATNAGAR_NP: Point = [87.2718, 26.4525];
const PUNE: Point = [73.8567, 18.5204];
const MUMBAI: Point = [72.8777, 19.0760];
const BENGALURU: Point = [77.5946, 12.9716];
const DELHI: Point = [77.2090, 28.6139];
const NASHIK: Point = [73.7898, 19.9975];
const GOA: Point = [73.8278, 15.4909];
const PUNE_KOTHRUD: Point = [73.8077, 18.5074];
const NAGPUR: Point = [79.0882, 21.1458];

const bangladeshDetourRoute: RoadRoute = {
  metres: 2_561_344,
  seconds: 120_113,
  legs: [{ metres: 2_561_344, seconds: 120_113 }],
  lines: [[IIT_GUWAHATI, SHILLONG, SYLHET_BD, BRAHMANBARIA_BD, KOLKATA, NAGPUR, COEP_PUNE]],
};
const nepalDetourRoute: RoadRoute = {
  metres: 2_500_600,
  seconds: 122_868,
  legs: [{ metres: 2_500_600, seconds: 122_868 }],
  lines: [[IIT_GUWAHATI, SILIGURI, BIRATNAGAR_NP, [85.0, 25.6], NAGPUR, COEP_PUNE]],
};
const domesticIndiaRoute: RoadRoute = {
  metres: 2_565_900,
  seconds: 124_560,
  legs: [{ metres: 2_565_900, seconds: 124_560 }],
  lines: [[IIT_GUWAHATI, SILIGURI, KISHANGANJ, [85.1376, 25.5941], [81.8463, 25.4358], NAGPUR, COEP_PUNE]],
};

function encodePolyline(points: Point[], precision = 5) {
  const factor = 10 ** precision;
  let lastLat = 0;
  let lastLon = 0;
  let out = '';
  const encodeValue = (value: number) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const [lon, lat] of points) {
    const iLat = Math.round(lat * factor);
    const iLon = Math.round(lon * factor);
    encodeValue(iLat - lastLat);
    encodeValue(iLon - lastLon);
    lastLat = iLat;
    lastLon = iLon;
  }
  return out;
}

test('country border analysis detects Bangladesh and Nepal detours while allowing coastal India and international routes', () => {
  assert.equal(countryAt(IIT_GUWAHATI), 'in');
  assert.equal(countryAt(COEP_PUNE), 'in');
  assert.equal(countryAt(DHAKA_BD), 'bd');
  assert.equal(countryAt(BIRATNAGAR_NP), 'np');

  const bd = analyzeRouteBorders(bangladeshDetourRoute.lines, { origin: IIT_GUWAHATI, destination: COEP_PUNE });
  assert.equal(bd.domesticRequired, true);
  assert.equal(bd.valid, false);
  assert.deepEqual(bd.foreignCountries, ['bd']);

  const np = analyzeRouteBorders(nepalDetourRoute.lines, { origin: IIT_GUWAHATI, destination: COEP_PUNE });
  assert.equal(np.valid, false);
  assert.deepEqual(np.foreignCountries, ['np']);

  const domestic = analyzeRouteBorders(domesticIndiaRoute.lines, { origin: IIT_GUWAHATI, destination: COEP_PUNE });
  assert.equal(domestic.valid, true);
  assert.deepEqual(domestic.foreignCountries, []);

  // Coastal highway dipping into water polygon gaps (Mumbai / Goa) must not falsely fail.
  const coastalMumbai = analyzeRouteBorders([[[73.8567, 18.5204], [72.95, 19.04], [72.8777, 19.076]]], { origin: PUNE, destination: MUMBAI });
  assert.equal(coastalMumbai.valid, true);

  // Legitimate international trip (Dhaka -> Kolkata) is permitted automatically.
  const intl = analyzeRouteBorders([[DHAKA_BD, KOLKATA]], { origin: DHAKA_BD, destination: KOLKATA });
  assert.equal(intl.domesticRequired, false);
  assert.equal(intl.valid, true);

  // Explicit allowInternational override permits cross-border routing even for same-country endpoints.
  const allowed = analyzeRouteBorders(bangladeshDetourRoute.lines, { origin: IIT_GUWAHATI, destination: COEP_PUNE }, { allowInternational: true });
  assert.equal(allowed.valid, true);
});

test('SmartRouter rejects Bangladesh and Nepal detours and recovers via domestic Siliguri-Kishanganj corridor', async () => {
  const calls: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const provider: RoutingProvider = {
    name: 'geoapify',
    supportsShortPreference: true,
    async route(points, _mode, options) {
      calls.push(`${points.length}:${options?.preference ?? 'balanced'}`);
      if (points.length === 2 && options?.preference !== 'short') {
        return [{ route: bangladeshDetourRoute, provider: 'geoapify', variant: 'balanced' }];
      }
      if (points.length === 2 && options?.preference === 'short') {
        return [{ route: nepalDetourRoute, provider: 'geoapify', variant: 'short' }];
      }
      // Domestic corridor via Siliguri + Kishanganj returns 3 legs which SmartRouter collapses to 1 leg.
      assert.deepEqual(points[1], SILIGURI);
      assert.deepEqual(points[2], KISHANGANJ);
      return [{
        provider: 'geoapify',
        variant: 'domestic-corridor',
        route: {
          metres: 2_565_900,
          seconds: 124_560,
          legs: [
            { metres: 420_000, seconds: 22_000 },
            { metres: 95_000, seconds: 6_500 },
            { metres: 2_050_900, seconds: 96_060 },
          ],
          lines: [
            [IIT_GUWAHATI, SILIGURI],
            [SILIGURI, KISHANGANJ],
            [KISHANGANJ, [85.1376, 25.5941], NAGPUR, COEP_PUNE],
          ],
        },
      }];
    },
  };

  const router = new SmartRouter({ providers: [provider], log: entry => logs.push(entry) });
  const result = await router.route([IIT_GUWAHATI, COEP_PUNE], 'drive');
  assert.ok(result);
  assert.equal(result.metres, 2_565_900);
  assert.equal(result.legs.length, 1);
  assert.equal(result.lines.length, 1);
  assert.deepEqual(calls, ['2:balanced', '4:balanced']);
  assert.equal(analyzeRouteBorders(result.lines, { origin: IIT_GUWAHATI, destination: COEP_PUNE }).valid, true);
  assert.ok(logs.some(entry => entry.operation === 'route_border_crossing'));
});

test('SmartRouter prefers valid domestic alternative returned alongside cross-border route without extra calls', async () => {
  let calls = 0;
  const provider: RoutingProvider = {
    name: 'google',
    async route() {
      calls++;
      return [
        { route: bangladeshDetourRoute, provider: 'google', variant: 'default' },
        { route: domesticIndiaRoute, provider: 'google', variant: 'alt-1' },
      ];
    },
  };
  const router = new SmartRouter({ providers: [provider], log: () => {} });
  const result = await router.route([IIT_GUWAHATI, COEP_PUNE], 'drive');
  assert.equal(calls, 1);
  assert.equal(result?.metres, 2_565_900);
});

test('SmartRouter fails over when primary provider is unavailable and fails clearly when no domestic route exists', async () => {
  const downPrimary: RoutingProvider = {
    name: 'geoapify',
    async route() { throw new DomainError(503, 'ROUTING_UNAVAILABLE', 'Primary unavailable'); },
  };
  const healthyBackup: RoutingProvider = {
    name: 'google',
    async route() {
      return [{ route: { metres: 141_600, seconds: 6_200, legs: [{ metres: 141_600, seconds: 6_200 }], lines: [[PUNE, MUMBAI]] }, provider: 'google', variant: 'default' }];
    },
  };
  const failoverRouter = new SmartRouter({ providers: [downPrimary, healthyBackup], log: () => {} });
  const mumbaiRoute = await failoverRouter.route([PUNE, MUMBAI], 'drive');
  assert.equal(mumbaiRoute?.metres, 141_600);

  const onlyBangladesh: RoutingProvider = {
    name: 'geoapify',
    supportsShortPreference: true,
    async route() {
      return [{ route: bangladeshDetourRoute, provider: 'geoapify', variant: 'balanced' }];
    },
  };
  const strictRouter = new SmartRouter({ providers: [onlyBangladesh], log: () => {} });
  await assert.rejects(
    strictRouter.route([IIT_GUWAHATI, COEP_PUNE], 'drive'),
    (error: unknown) => error instanceof DomainError && error.code === 'NO_DOMESTIC_ROUTE' && error.status === 422,
  );
});

test('SmartRouter cache deduplicates concurrent requests and isolates parameters', async () => {
  let calls = 0;
  const provider: RoutingProvider = {
    name: 'geoapify',
    async route(points, mode) {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 15));
      return [{
        provider: 'geoapify',
        variant: mode,
        route: {
          metres: mode === 'walk' ? 500 : 141_600,
          seconds: mode === 'walk' ? 360 : 6_200,
          legs: [{ metres: mode === 'walk' ? 500 : 141_600, seconds: mode === 'walk' ? 360 : 6_200 }],
          lines: [[points[0], points[1]]],
        },
      }];
    },
  };
  const cache = new SharedRouteCache(16);
  const first = new SmartRouter({ providers: [provider], cache, log: () => {} });
  const second = new SmartRouter({ providers: [provider], cache, log: () => {} });

  const [a, b] = await Promise.all([
    first.route([PUNE, MUMBAI], 'drive'),
    second.route([PUNE, MUMBAI], 'drive'),
  ]);
  assert.equal(a?.metres, 141_600);
  assert.equal(b?.metres, 141_600);
  assert.equal(calls, 1);

  // Different mode or allowInternational flag must not reuse the cached entry.
  assert.equal((await second.route([PUNE, MUMBAI], 'walk'))?.metres, 500);
  assert.equal(calls, 2);
  await second.route([PUNE, MUMBAI], 'drive', { allowInternational: true });
  assert.equal(calls, 3);
  // Existing domestic journeys still hit cache cleanly.
  for (const [origin, dest] of [[PUNE, BENGALURU], [PUNE, DELHI], [PUNE, NASHIK], [PUNE, GOA], [COEP_PUNE, PUNE_KOTHRUD]] as [Point, Point][]) {
    const route = await second.route([origin, dest], 'drive');
    assert.ok(route);
  }
  assert.equal(calls, 8);
  await first.route([[PUNE[0]+0.00003,PUNE[1]],MUMBAI],'drive');
  assert.equal(calls,9);
});

test('Google Routes v2 and Valhalla adapters decode polylines, preserve domestic penalties and expose alternatives', async () => {
  const sampleLine: Point[] = [PUNE, [73.3, 18.8], MUMBAI];
  const google = new GoogleRoutesProvider({
    apiKey: 'synthetic-google-key',
    trafficAware: true,
    transport: async (input, init) => {
      assert.equal(String(input), 'https://routes.googleapis.com/directions/v2:computeRoutes');
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers['X-Goog-Api-Key'], 'synthetic-google-key');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.computeAlternativeRoutes, true);
      assert.equal(body.routingPreference, 'TRAFFIC_AWARE');
      return Response.json({
        routes: [{
          distanceMeters: 148_500,
          duration: '9120s',
          polyline: { encodedPolyline: encodePolyline(sampleLine, 5) },
          legs: [{ distanceMeters: 148_500, duration: '9120s' }],
          routeLabels: ['DEFAULT_ROUTE'],
        }],
      });
    },
  });
  const googleRoutes = await google.route([PUNE, MUMBAI], 'drive');
  assert.equal(googleRoutes.length, 1);
  assert.equal(googleRoutes[0].route.metres, 148_500);
  assert.equal(googleRoutes[0].route.seconds, 9120);
  assert.equal(googleRoutes[0].route.lines[0].length, 3);

  const valhalla = new ValhallaRouterProvider({
    url: 'http://valhalla.internal',
    transport: async (input, init) => {
      assert.equal(String(input), 'http://valhalla.internal/route');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.costing_options.auto.country_crossing_penalty, 86_400);
      assert.equal(body.alternates, 2);
      return Response.json({
        trip: {
          summary: { length: 148.5, time: 9120 },
          legs: [{ summary: { length: 148.5, time: 9120 }, shape: encodePolyline([PUNE,[73.32,19.25],MUMBAI], 6) }],
        },
      });
    },
  });
  const valhallaRoutes = await valhalla.route([PUNE, MUMBAI], 'drive');
  assert.equal(valhallaRoutes.length, 1);
  assert.equal(valhallaRoutes[0].route.metres, 148_500);
  assert.deepEqual(decodePolyline(encodePolyline(sampleLine, 6), 6).length, 3);

  // Leg collapse merges detour segments back to a single leg.
  const collapsed = collapseRouteLegs({
    metres: 300,
    seconds: 60,
    legs: [{ metres: 100, seconds: 20 }, { metres: 200, seconds: 40 }],
    lines: [[PUNE, [73.82, 18.51]], [[73.82, 18.51], PUNE_KOTHRUD]],
  });
  assert.equal(collapsed.legs.length, 1);
  assert.equal(collapsed.lines.length, 1);
  assert.equal(collapsed.lines[0].length, 3);

  // Optional routing configuration validates cleanly.
  const cfg = configuration({ ROUTING_PROVIDER: 'google', GOOGLE_ROUTES_API_KEY: 'synthetic', GOOGLE_ROUTES_TRAFFIC: 'true' });
  assert.equal(cfg.routingProvider, 'google');
  assert.equal(cfg.googleRoutes?.trafficAware, true);
  assert.throws(() => configuration({ ROUTING_PROVIDER: 'unknown' }), /ROUTING_PROVIDER/);
});

test('RDP route simplification shrinks collinear geometry while keeping endpoints, curves and walking routes intact', () => {
  const straightWithBend: Point[] = [];
  for (let i = 0; i <= 100; i++) straightWithBend.push([73.8 + i * 0.001, 18.5]);
  straightWithBend[50] = [73.85, 18.505]; // ~556 m bend must be preserved
  const simplified = simplifyLine(straightWithBend, 20);
  assert.deepEqual(simplified[0], straightWithBend[0]);
  assert.deepEqual(simplified.at(-1), straightWithBend.at(-1));
  assert.ok(simplified.length < 10);
  assert.ok(simplified.some(point => point[1] === 18.505));

  const walkRoute: RoadRoute = { metres: 400, seconds: 300, legs: [{ metres: 400, seconds: 300 }], lines: [straightWithBend] };
  assert.equal(simplifyRoute(walkRoute, 'walk').lines[0].length, straightWithBend.length);

  const driveRoute: RoadRoute = { metres: 120_000, seconds: 7200, legs: [{ metres: 120_000, seconds: 7200 }], lines: [straightWithBend] };
  const simplifiedDrive = simplifyRoute(driveRoute, 'drive');
  assert.equal(simplifiedDrive.metres, 120_000);
  assert.equal(simplifiedDrive.seconds, 7200);
  assert.ok(simplifiedDrive.lines[0].length < straightWithBend.length);
});

test('PostgreSQL L2 route_cache persists across restarts, simplifies stored geometry and ignores expired entries', async () => {
  const db = await openDatabase();
  await migrate(db);
  try {
    let calls = 0;
    const provider: RoutingProvider = {
      name: 'geoapify',
      async route() {
        calls++;
        const pts: Point[] = [];
        for (let i = 0; i <= 50; i++) pts.push([73.8567 + (72.8777 - 73.8567) * (i / 50), 18.5204 + (19.0760 - 18.5204) * (i / 50)]);
        return [{
          provider: 'geoapify',
          variant: 'balanced',
          route: { metres: 141_600, seconds: 6_200, legs: [{ metres: 141_600, seconds: 6_200 }], lines: [pts] },
        },{provider:"geoapify",variant:"alt",route:{metres:142000,seconds:6210,legs:[{metres:142000,seconds:6210}],lines:[pts]}}];
      },
    };
    const persistence = postgresRoutePersistence(db, () => {});
    const cacheA = new SharedRouteCache(16, persistence);
    const routerA = new SmartRouter({ providers: [provider], cache: cacheA, log: () => {} });
    const first = await routerA.route([PUNE, MUMBAI], 'drive');
    assert.ok(first);
    assert.equal(calls, 1);
    assert.ok(first.lines[0].length < 51);

    await cacheA.flush();

    // Simulate a server restart with a brand-new empty L1 memory cache.
    const cacheB = new SharedRouteCache(16, persistence);
    const routerB = new SmartRouter({ providers: [provider], cache: cacheB, log: () => {} });
    const second = await routerB.route([PUNE, MUMBAI], 'drive');
    assert.equal(second?.metres, 141_600);
    assert.equal(cacheB.alternatives.get(second!)?.seconds,6210);
    assert.equal(calls, 1);

    // Expired L2 rows are ignored and re-fetched.
    await db.query("UPDATE route_cache SET expires_at = clock_timestamp() - interval '1 minute'");
    const cacheC = new SharedRouteCache(16, persistence);
    const routerC = new SmartRouter({ providers: [provider], cache: cacheC, log: () => {} });
    const third = await routerC.route([PUNE, MUMBAI], 'drive');
    assert.equal(third?.metres, 141_600);
    assert.equal(calls, 2);
    await cacheC.flush();
  } finally {
    await db.close();
  }
});

test('Valhalla balances ETA and distance and honors short preference',async()=>{
  const trip=(length:number,time:number)=>({summary:{length,time},legs:[{summary:{length,time},shape:encodePolyline([PUNE,[73.32,length>160?19.39:length>145?19.26:19.2],MUMBAI],6)}]});
  const router=new ValhallaRouterProvider({url:'http://fixture.local',transport:async()=>Response.json({
    trip:trip(170,7300),alternates:[{trip:trip(150,7400)},{trip:trip(142,9200)}]
  })});
  assert.equal((await router.route([PUNE,MUMBAI],'drive'))[0].route.metres,150000);
  assert.equal((await router.route([PUNE,MUMBAI],'drive',{preference:'short'}))[0].route.metres,142000);
});

test('Valhalla rejects implausible lengths and keeps close choices stable across provider reordering',async()=>{
  const trip=(length:number,time:number,lat:number)=>({summary:{length,time},legs:[{summary:{length,time},shape:encodePolyline([PUNE,[73.32,lat],MUMBAI],6)}]});
  const a=trip(148,7400,19.24),b=trip(150,7350,19.26);
  for(const pair of [[a,b],[b,a]]){
    const router=new ValhallaRouterProvider({url:'http://fixture.local',transport:async()=>Response.json({
      trip:trip(35,1400,19.25),alternates:pair.map(trip=>({trip}))
    })});
    const candidates=await router.route([PUNE,MUMBAI],'drive');
    assert.deepEqual(candidates.map(x=>x.route.metres),[148000,150000]);
  }
});

test('regional Valhalla chooses by actual endpoints across India and USA',async()=>{
  const {regionalValhalla}=await import('./valhalla-router.ts');
  const hosts:string[]=[];
  const router=regionalValhalla(undefined,{in:'https://india.test',us:'https://us.test'},async url=>{
    hosts.push(new URL(String(url)).hostname);
    return new Response(null,{status:404});
  })!;
  await router.route([[77.5946,12.9716],[76.6394,12.2958]],'drive');
  await router.route([[-118.2437,34.0522],[-117.1611,32.7157]],'drive');
  assert.deepEqual(hosts,['india.test','us.test']);
});

test('regional graph has priority only inside its country and failed graphs fall back',async()=>{
  const {regionalValhalla}=await import('./valhalla-router.ts');
  const calls:string[]=[];
  const locations:Record<string,Point[]>={gb:[[-0.1276,51.5072],[-1.2577,51.752]],ca:[[-79.38,43.65],[-75.69,45.42]],de:[[13.405,52.52],[12.37,51.34]],au:[[151.21,-33.87],[149.13,-35.28]]};
  const graph=regionalValhalla(undefined,Object.fromEntries(Object.keys(locations).map(k=>[k,'https://'+k+'.test'])),async url=>{
    calls.push(new URL(String(url)).hostname);
    return new Response(null,{status:503});
  })!;
  const fallback:RoutingProvider={name:'geoapify',async route(points){
    calls.push('fallback');
    return [{provider:'geoapify',variant:'balanced',route:{lines:[points],metres:100000,seconds:5000,legs:[{metres:100000,seconds:5000}]}}];
  }};
  const router=new SmartRouter({providers:[fallback,graph],log:()=>{}});
  for(const [id,points] of Object.entries(locations)){
    assert.ok(await router.route(points,'drive'));
    assert.deepEqual(calls.splice(0),[id+'.test','fallback']);
  }
  assert.equal(graph.preferredFor?.([locations.ca[0],locations.de[0]]),false);
  assert.equal(graph.preferredFor?.([PUNE,MUMBAI]),false);
});

test('regional country data retains mainland Australia, its islands and Manhattan',()=>{
  assert.equal(countryAt([151.21,-33.87]),'au');
  assert.equal(countryAt([-74.006,40.7128]),'us');
  assert.equal(countryAt([149.13,-35.28]),'au');
});
