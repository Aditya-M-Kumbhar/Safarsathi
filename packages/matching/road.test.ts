import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Point, RoadRoute, RoutingPort } from '../contracts/road.ts';
import { matchRoadJourney, type RoadJourney, type RoadRequest } from './road.ts';

const a: Point = [73.76,18.55];
const b: Point = [73.77,18.55];
const c: Point = [73.78,18.55];
const d: Point = [73.79,18.55];
const baseline: RoadRoute = { metres: 3500, seconds: 420, legs: [{ metres: 3500, seconds: 420 }], lines: [[a,b,c,d]] };
const ride: RoadJourney = { origin: a, destination: d, departure: 1000, baseline, extraMetres: 600, extraSeconds: 300, maxWaitSeconds: 120 };
const passenger: RoadRequest = { origin: b, destination: c, ready: 1000, latestPickup: 1200, latestArrival: 1600,
  pickupWalkMax: 400, dropWalkMax: 400 };
const points = [{ id: 'b', label: 'Pickup B', point: b }, { id: 'c', label: 'Drop-off C', point: c }];
const route: RoadRoute = { metres: 3500, seconds: 420, legs: [{ metres: 1000, seconds: 90 }, { metres: 1000, seconds: 180 },
  { metres: 1500, seconds: 150 }], lines: [[a,b],[b,c],[c,d]] };
const road: RoutingPort = { route: async () => route };

test('aligns ordered stops and includes service dwell in detour and arrival', async () => {
  const result = await matchRoadJourney(ride, passenger, points, road);
  assert.equal(result.matches[0].pickupAt, 1090);
  assert.equal(result.matches[0].arrivalAt, 1345);
  assert.equal(result.matches[0].driverExtraSeconds, 75);
  assert.deepEqual(await matchRoadJourney(ride, passenger, points, road), result);
});
test('excludes reversed trips, inaccessible walking paths and driver wait violations', async () => {
  assert.equal((await matchRoadJourney(ride, { ...passenger, origin: c, destination: b }, points, road)).matches.length, 0);
  const north: Point = [73.77,18.552];
  const walking: RoutingPort = { route: async (_, mode) => mode === 'walk' ? { ...route, metres: 900 } : route };
  assert.equal((await matchRoadJourney(ride, { ...passenger, origin: north }, points, walking)).matches.length, 0);
  assert.equal((await matchRoadJourney(ride, { ...passenger, ready: 1230, latestPickup: 1400 }, points, road)).matches.length, 0);
  assert.equal((await matchRoadJourney(ride, { ...passenger, latestArrival: 1300 }, points, road)).matches.length, 0);
});
