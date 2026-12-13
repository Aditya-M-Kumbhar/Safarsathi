import type { Point, RoadRoute, RoutingPort } from '../contracts/road.ts';
import { metresBetween, projections } from '../geo/geometry.ts';

export type MeetingPoint = { id: string; label: string; point: Point };
export type RoadJourney = {
  origin: Point; destination: Point; departure: number; baseline: RoadRoute;
  extraMetres: number; extraSeconds: number; maxWaitSeconds: number;
};
export type RoadRequest = {
  origin: Point; destination: Point; ready: number; latestPickup: number; latestArrival: number;
  pickupWalkMax: number; dropWalkMax: number;
};
export interface RoadMatch {
  pickup: MeetingPoint; dropoff: MeetingPoint; pickupAt: number; dropoffAt: number; arrivalAt: number;
  walkingMetres: number; walkingSeconds: number; driverExtraMetres: number; driverExtraSeconds: number;
  sharedMetres: number; score: number; path: Point[][];
}

const zeroWalk: RoadRoute = { metres: 0, seconds: 0, legs: [], lines: [] };
const pickupDwell = 45;
const dropDwell = 30;

export async function matchRoadJourney(journey: RoadJourney, passenger: RoadRequest, stops: readonly MeetingPoint[],
  routing: RoutingPort, maxPairs = 2) {
  const within = (endpoint: Point, maxWalk: number) => stops.map(stop => ({
    stop, walkLowerBound: metresBetween(endpoint, stop.point),
    occurrences: projections(journey.baseline.lines, stop.point, Math.max(100, journey.extraMetres)),
  })).filter(option => option.walkLowerBound <= maxWalk && option.occurrences.length);
  const eligible = within(passenger.origin, passenger.pickupWalkMax).flatMap(pickup =>
    within(passenger.destination, passenger.dropWalkMax).flatMap(dropoff => {
      if (pickup.stop.id === dropoff.stop.id || !pickup.occurrences.some(a => dropoff.occurrences.some(b => b.progress - a.progress > 50))) return [];
      return [{ pickup: pickup.stop, dropoff: dropoff.stop, total: pickup.walkLowerBound + dropoff.walkLowerBound }];
    })).sort((a, b) => a.total - b.total || a.pickup.id.localeCompare(b.pickup.id) || a.dropoff.id.localeCompare(b.dropoff.id));

  const results: RoadMatch[] = [];
  const walk = (from: Point, to: Point) => metresBetween(from, to) === 0 ? Promise.resolve(zeroWalk) : routing.route([from, to], 'walk');
  for (const { pickup, dropoff } of eligible.slice(0, maxPairs)) {
    const pickupWalk = await walk(passenger.origin, pickup.point);
    if (!pickupWalk || pickupWalk.metres > passenger.pickupWalkMax) continue;
    const dropWalk = await walk(dropoff.point, passenger.destination);
    if (!dropWalk || dropWalk.metres > passenger.dropWalkMax) continue;
    const drive = await routing.route([journey.origin, pickup.point, dropoff.point, journey.destination], 'drive');
    if (drive?.legs.length !== 3) continue;
    const [approach, shared] = drive.legs;
    if (shared.metres <= 0 || shared.seconds <= 0) continue;
    const driverAtPickup = journey.departure + approach.seconds;
    const passengerAtPickup = passenger.ready + pickupWalk.seconds;
    const wait = Math.max(0, passengerAtPickup - driverAtPickup);
    const pickupAt = driverAtPickup + wait;
    const dropoffAt = pickupAt + pickupDwell + shared.seconds;
    const arrivalAt = dropoffAt + dropDwell + dropWalk.seconds;
    const driverExtraMetres = Math.max(0, drive.metres - journey.baseline.metres);
    const driverExtraSeconds = Math.max(0, drive.seconds + wait + pickupDwell + dropDwell - journey.baseline.seconds);
    if (wait > journey.maxWaitSeconds || pickupAt > passenger.latestPickup || arrivalAt > passenger.latestArrival ||
        driverExtraMetres > journey.extraMetres || driverExtraSeconds > journey.extraSeconds) continue;
    const walkingSeconds = pickupWalk.seconds + dropWalk.seconds;
    const walkingMetres = pickupWalk.metres + dropWalk.metres;
    const normalized = (amount: number, scale: number) => Math.min(3, amount / scale);
    const score = Math.round(1e6 * (0.25 * normalized(driverExtraSeconds, 300) +
      0.12 * normalized(driverExtraMetres, 600) + 0.22 * normalized(walkingSeconds, 600) + 0.12 * normalized(pickupAt - passengerAtPickup, 300)));
    results.push({ pickup, dropoff, pickupAt, dropoffAt, arrivalAt, walkingMetres, walkingSeconds,
      driverExtraMetres, driverExtraSeconds, sharedMetres: shared.metres, score, path: [drive.lines[1]] });
  }
  return { partial: eligible.length > maxPairs,
    matches: results.sort((a, b) => a.score - b.score || a.pickupAt - b.pickupAt || a.pickup.id.localeCompare(b.pickup.id) || a.dropoff.id.localeCompare(b.dropoff.id)) };
}
