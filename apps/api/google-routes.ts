import { z } from 'zod';
import { maxRoadMetres, maxRoadSeconds, wgs84, type Point, type RoadRoute } from '../../packages/contracts/road.ts';
import { metresBetween } from '../../packages/geo/geometry.ts';
import { DomainError } from './market.ts';
import { decodePolyline, type RouteCandidate, type RouteRequestOptions, type RoutingProvider } from './routing.ts';

const durationSchema = z.string().regex(/^\d+(?:\.\d+)?s$/);
const googleRouteSchema = z.object({
  routes: z.array(z.object({
    distanceMeters: z.number().min(0).max(maxRoadMetres),
    duration: durationSchema,
    polyline: z.object({ encodedPolyline: z.string().min(1) }),
    legs: z.array(z.object({
      distanceMeters: z.number().min(0).max(maxRoadMetres),
      duration: durationSchema,
    })).optional(),
    routeLabels: z.array(z.string()).optional(),
  })).max(5).optional(),
});

const parseSeconds = (value: string) => Math.ceil(Number(value.slice(0, -1)));
const quota = () => new DomainError(429, 'ROUTING_LIMIT', 'Route planning is busy. Try again shortly.');
const unavailable = () => new DomainError(503, 'ROUTING_UNAVAILABLE', 'Road routing is temporarily unavailable.');

export interface GoogleRoutesOptions {
  apiKey: string;
  trafficAware?: boolean;
  transport?: typeof fetch;
  endpoint?: string;
}

/**
 * Optional Google Routes API v2 adapter (`computeRoutes`).
 *
 * Keeps the API key strictly server-side in `X-Goog-Api-Key`. Uses a minimal field mask
 * so requests default to the Essentials SKU (or Pro when `trafficAware` is enabled).
 */
export class GoogleRoutesProvider implements RoutingProvider {
  readonly name = 'google';
  readonly supportsShortPreference = false;
  readonly supportsTraffic: boolean;
  private running = 0;
  private pauseUntil = 0;
  private readonly apiKey: string;
  private readonly transport: typeof fetch;
  private readonly endpoint: string;

  constructor(options: GoogleRoutesOptions) {
    this.apiKey = options.apiKey;
    this.supportsTraffic = Boolean(options.trafficAware);
    this.transport = options.transport ?? fetch;
    this.endpoint = options.endpoint ?? 'https://routes.googleapis.com/directions/v2:computeRoutes';
  }

  async route(points: Point[], mode: 'drive' | 'walk', _options: RouteRequestOptions = {}): Promise<RouteCandidate[]> {
    if (points.length < 2 || points.some(point => !wgs84.safeParse(point).success)) return [];
    if (Date.now() < this.pauseUntil) throw unavailable();
    if (this.running >= 4) throw quota();

    const direct = points.slice(1).reduce((sum, point, index) => sum + metresBetween(points[index], point), 0);
    if (direct > maxRoadMetres) return [];

    this.running++;
    try {
      const origin = points[0];
      const destination = points.at(-1)!;
      const intermediates = points.slice(1, -1).map(([longitude, latitude]) => ({
        location: { latLng: { latitude, longitude } },
      }));
      const body: Record<string, unknown> = {
        origin: { location: { latLng: { latitude: origin[1], longitude: origin[0] } } },
        destination: { location: { latLng: { latitude: destination[1], longitude: destination[0] } } },
        travelMode: mode === 'walk' ? 'WALK' : 'DRIVE',
        units: 'METRIC',
        polylineQuality: 'OVERVIEW',
        polylineEncoding: 'ENCODED_POLYLINE',
        computeAlternativeRoutes: points.length === 2 && mode === 'drive',
      };
      if (intermediates.length) body.intermediates = intermediates;
      if (mode === 'drive') {
        body.routingPreference = this.supportsTraffic ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE';
      }

      const timeout = direct >= 200_000 ? 15_000 : 5_000;
      let reply: Response;
      try {
        reply = await this.transport(this.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': this.apiKey,
            'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.legs.distanceMeters,routes.legs.duration,routes.routeLabels',
          },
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
      const parsed = googleRouteSchema.safeParse(raw);
      if (!parsed.success) throw unavailable();

      const snapLimit = mode === 'walk' ? 45 : direct >= 200_000 ? 500 : 75;
      const results: RouteCandidate[] = [];
      for (const [index, entry] of (parsed.data.routes ?? []).entries()) {
        const seconds = parseSeconds(entry.duration);
        if (seconds < 0 || seconds > maxRoadSeconds) continue;
        const line = decodePolyline(entry.polyline.encodedPolyline, 5);
        if (line.length < 2) continue;
        if (metresBetween(line[0], origin) > snapLimit || metresBetween(line.at(-1)!, destination) > snapLimit) continue;
        const legs = entry.legs?.length === points.length - 1
          ? entry.legs.map(leg => ({ metres: Math.ceil(leg.distanceMeters), seconds: parseSeconds(leg.duration) }))
          : [{ metres: Math.ceil(entry.distanceMeters), seconds }];
        const route: RoadRoute = {
          metres: Math.ceil(entry.distanceMeters),
          seconds,
          lines: [line],
          legs,
        };
        results.push({
          route,
          provider: this.name,
          variant: entry.routeLabels?.join(',') || `alt-${index}`,
        });
      }
      return results;
    } finally {
      this.running--;
    }
  }
}
