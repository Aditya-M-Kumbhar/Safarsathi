import { z } from 'zod';
import { maxRoadMetres, maxRoadSeconds, wgs84, type Point, type RoadRoute } from '../../packages/contracts/road.ts';
import { metresBetween } from '../../packages/geo/geometry.ts';
import { DomainError } from './market.ts';
import { decodePolyline, type RouteCandidate, type RouteRequestOptions, type RoutingProvider } from './routing.ts';

const legSchema = z.object({
  summary: z.object({
    length: z.number().min(0), // km
    time: z.number().min(0).max(maxRoadSeconds), // seconds
  }),
  shape: z.string().min(1),
});
const tripSchema = z.object({
  summary: z.object({
    length: z.number().min(0),
    time: z.number().min(0).max(maxRoadSeconds),
  }),
  legs: z.array(legSchema).min(1),
});
const valhallaResponseSchema = z.object({
  trip: tripSchema,
  alternates: z.array(z.object({ trip: tripSchema })).max(4).optional(),
});

const quota = () => new DomainError(429, 'ROUTING_LIMIT', 'Route planning is busy. Try again shortly.');
const unavailable = () => new DomainError(503, 'ROUTING_UNAVAILABLE', 'Road routing is temporarily unavailable.');

export interface ValhallaRouterOptions {
  url: string;
  transport?: typeof fetch;
}

/**
 * Optional self-hosted Valhalla `/route` adapter.
 *
 * Applies a high `country_crossing_penalty` (24 hours) when domestic routing is preferred,
 * and requests up to two alternate routes for single-leg journeys so border-crossing
 * detours can be filtered out in favour of domestic highways.
 */
export class ValhallaRouterProvider implements RoutingProvider {
  readonly name = 'valhalla';
  readonly supportsShortPreference = false;
  readonly supportsTraffic = false;
  private running = 0;
  private pauseUntil = 0;
  private readonly url: string;
  private readonly transport: typeof fetch;

  constructor(options: ValhallaRouterOptions) {
    this.url = options.url.endsWith('/') ? options.url : options.url + '/';
    this.transport = options.transport ?? fetch;
  }

  async route(points: Point[], mode: 'drive' | 'walk', options: RouteRequestOptions = {}): Promise<RouteCandidate[]> {
    if (points.length < 2 || points.some(point => !wgs84.safeParse(point).success)) return [];
    if (Date.now() < this.pauseUntil) throw unavailable();
    if (this.running >= 4) throw quota();

    const direct = points.slice(1).reduce((sum, point, index) => sum + metresBetween(points[index], point), 0);
    if (direct > maxRoadMetres) return [];

    this.running++;
    try {
      const costing = mode === 'walk' ? 'pedestrian' : 'auto';
      const domesticPenalty = options.allowInternational ? 600 : 86_400;
      const body = {
        locations: points.map(([lon, lat]) => ({ lon, lat })),
        costing,
        costing_options: {
          [costing]: mode === 'drive' ? {
            country_crossing_cost: 600,
            country_crossing_penalty: domesticPenalty,
            use_ferry: 0.2,
          } : {
            walking_speed: 5.1,
          },
        },
        directions_options: { units: 'kilometers' },
        alternates: points.length === 2 && mode === 'drive' ? 2 : 0,
      };

      const timeout = direct >= 200_000 ? 15_000 : 5_000;
      let reply: Response;
      try {
        reply = await this.transport(new URL('route', this.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeout),
          redirect: 'error',
        });
      } catch {
        this.pauseUntil = Date.now() + 5_000;
        throw unavailable();
      }

      if (reply.status === 400 || reply.status === 404) return [];
      if (!reply.ok) {
        this.pauseUntil = Date.now() + (reply.status === 429 ? 30_000 : 5_000);
        throw unavailable();
      }

      let raw: unknown;
      try { raw = await reply.json(); } catch { throw unavailable(); }
      const parsed = valhallaResponseSchema.safeParse(raw);
      if (!parsed.success) throw unavailable();

      const snapLimit = mode === 'walk' ? 45 : direct >= 200_000 ? 500 : 75;
      const trips = [parsed.data.trip, ...(parsed.data.alternates?.map(entry => entry.trip) ?? [])];
      const results: RouteCandidate[] = [];

      for (const [index, trip] of trips.entries()) {
        const metres = Math.ceil(trip.summary.length * 1000);
        const seconds = Math.ceil(trip.summary.time);
        if (metres > maxRoadMetres || seconds > maxRoadSeconds) continue;
        if (trip.legs.length !== points.length - 1) continue;
        const lines = trip.legs.map(leg => decodePolyline(leg.shape, 6));
        if (lines.some(line => line.length < 2)) continue;
        if (lines.some((line, i) => metresBetween(line[0], points[i]) > snapLimit || metresBetween(line.at(-1)!, points[i + 1]) > snapLimit)) {
          continue;
        }
        const route: RoadRoute = {
          metres,
          seconds,
          lines,
          legs: trip.legs.map(leg => ({ metres: Math.ceil(leg.summary.length * 1000), seconds: Math.ceil(leg.summary.time) })),
        };
        results.push({ route, provider: this.name, variant: index === 0 ? 'primary' : `alt-${index}` });
      }
      return results;
    } finally {
      this.running--;
    }
  }
}
