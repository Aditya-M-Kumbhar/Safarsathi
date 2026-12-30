import { z } from 'zod';
import { maxRoadMetres, maxRoadSeconds, wgs84, type Point, type RoadPlace, type RoadRoute, type RoutingPort } from '../../packages/contracts/road.ts';
import { metresBetween } from '../../packages/geo/geometry.ts';
import { defaultGeoBudget } from './config.ts';
import type { Database } from './db.ts';
import { DomainError } from './market.ts';
import {rankDriveRoutes, type RouteCandidate, type RouteRequestOptions, type RoutingProvider } from './routing.ts';

const properties = z.object({ place_id: z.string().max(512), formatted: z.string().max(300), lon: z.number(), lat: z.number(),
  country_code:z.string().optional() });
const placesSchema = z.object({ features: z.array(z.object({ properties })).max(12) });
const line = z.array(wgs84).min(2).max(150000);
const totals = { distance: z.number().min(0).max(maxRoadMetres), time: z.number().min(0).max(maxRoadSeconds) };
const routeSchema = z.object({ features: z.array(z.object({
  geometry: z.object({ type: z.literal('MultiLineString'), coordinates: z.array(line).max(5) }),
  properties: z.object({ ...totals, mode: z.enum(['drive','walk']), distance_units: z.literal('meters'),
    legs: z.array(z.object(totals)).max(5),
    waypoints: z.array(z.object({ location: wgs84, original_index: z.number().int().min(0) })).max(6) }),
})).max(4) });
const quota = () => new DomainError(429, 'ROUTING_LIMIT', 'Route planning is busy. Try again shortly.');
const upstreamUnavailable = () => new DomainError(503, 'ROUTING_UNAVAILABLE', 'Road routing is temporarily unavailable.');

export type GeoBudget = { daily: number; guestDaily: number; primaryDaily?: number };

export class Geoapify {
  private running = 0;
  private primaryPauseUntil = 0;
  private fallbackPauseUntil = 0;
  constructor(private readonly db: Database, private readonly key: string, private readonly transport = fetch,
    private readonly budget: GeoBudget = defaultGeoBudget, private readonly fallbackKey?: string) {}

  private async reserve(actorId: string, cost: number): Promise<number> {
    return this.db.transaction(async tx => {
      const buckets = [
        ['day', "date_trunc('day', clock_timestamp(), 'UTC')", this.budget.daily],
        ['minute:' + actorId, "date_trunc('minute', clock_timestamp())", 45],
        ...(actorId.startsWith('guest:') ? [
          ['autocomplete-day', "date_trunc('day', clock_timestamp(), 'UTC')", this.budget.guestDaily] as const,
          ['autocomplete-minute', "date_trunc('minute', clock_timestamp())", 90] as const,
        ] : []),
      ] as const;
      let dayUsed = 0;
      for (const [category, bucket, limit] of buckets) {
        if (cost > limit) throw quota();
        const result = await tx.query(`INSERT INTO route_credits(window_scope,window_start,used)
          VALUES ($1,${bucket},$2) ON CONFLICT (window_scope,window_start) DO UPDATE
          SET used=route_credits.used+EXCLUDED.used WHERE route_credits.used+EXCLUDED.used<=$3 RETURNING used`, [category, cost, limit]);
        if (!result.rows.length) throw quota();
        if (category === 'day') dayUsed = Number((result.rows[0] as { used: number | string }).used);
      }
      return dayUsed;
    });
  }

  private async fetchWithKey(apiKey: string, endpoint: string, params: Record<string, string>, timeout: number) {
    const url = new URL(endpoint, 'https://api.geoapify.com');
    url.search = new URLSearchParams({ ...params, apiKey }).toString();
    return this.transport(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  }

  private async request(actorId: string, endpoint: string, params: Record<string, string>, cost: number, timeout = 3500) {
    const now = Date.now();
    const primaryPaused = now < this.primaryPauseUntil;
    const fallbackPaused = !this.fallbackKey || now < this.fallbackPauseUntil;
    if (primaryPaused && fallbackPaused) throw upstreamUnavailable();
    if (this.running >= 3) throw quota();
    this.running++;
    try {
      const dayUsed = await this.reserve(actorId, cost);
      const primaryLimit = this.budget.primaryDaily ?? defaultGeoBudget.primaryDaily;
      const useFallbackFirst = Boolean(this.fallbackKey) && (dayUsed > primaryLimit || primaryPaused);
      let usingFallback = useFallbackFirst;
      let reply: Response;
      try {
        reply = await this.fetchWithKey(usingFallback ? this.fallbackKey! : this.key, endpoint, params, timeout);
      } catch {
        if (usingFallback) this.fallbackPauseUntil = Date.now() + 5000;
        else this.primaryPauseUntil = Date.now() + 5000;
        throw upstreamUnavailable();
      }
      if (!usingFallback && this.fallbackKey && [401, 402, 403, 429].includes(reply.status)) {
        this.primaryPauseUntil = Date.now() + (reply.status === 429 ? 30000 : 300000);
        if (Date.now() >= this.fallbackPauseUntil) {
          usingFallback = true;
          try {
            reply = await this.fetchWithKey(this.fallbackKey, endpoint, params, timeout);
          } catch {
            this.fallbackPauseUntil = Date.now() + 5000;
            throw upstreamUnavailable();
          }
        }
      }
      if (reply.status === 400 || reply.status === 404 || reply.status === 422) {
        if (endpoint === '/v1/routing') return null;
      }
      if (!reply.ok) {
        const pauseMs = reply.status === 429 ? 30000 : 5000;
        if (usingFallback) this.fallbackPauseUntil = Date.now() + pauseMs;
        else this.primaryPauseUntil = Date.now() + pauseMs;
        throw upstreamUnavailable();
      }
      try { return await reply.json() as unknown; } catch { throw upstreamUnavailable(); }
    } finally { this.running--; }
  }

  async autocomplete(actorId: string, text: string, country?: string): Promise<RoadPlace[]> {
    const raw = await this.request(actorId, '/v1/geocode/autocomplete', { text, format: 'geojson', limit: '5',
      ...(country ? { filter:'countrycode:'+country } : { bias:'countrycode:none' }) }, 1);
    const parsed = placesSchema.safeParse(raw);
    if (!parsed.success) throw upstreamUnavailable();
    return parsed.data.features.flatMap(({ properties: place }) => {
      if (country && place.country_code?.toLowerCase()!==country) return [];
      const point = wgs84.safeParse([place.lon, place.lat]);
      return point.success ? [{ id: place.place_id, label: place.formatted, point: point.data }] : [];
    }).slice(0, 5);
  }

  async nearbyLabel(actorId:string,point:Point):Promise<string|undefined> {
    const raw=await this.request(actorId,'/v1/geocode/reverse',{lon:String(point[0]),lat:String(point[1]),format:'geojson',limit:'1'},1);
    const parsed=placesSchema.safeParse(raw);
    if(!parsed.success)throw upstreamUnavailable();
    const address=parsed.data.features[0]?.properties;
    if(address && metresBetween(point,[address.lon,address.lat])<=150) return 'Near '+address.formatted;
    return undefined;
  }

  router(actorId: string): RoutingPort {
    return { route: (points, mode) => this.route(actorId, points, mode) };
  }

  asProvider(actorId: string): RoutingProvider {
    return {
      name: 'geoapify',
      supportsShortPreference: true,
      supportsTraffic: false,
      route: (points, mode, options) => this.routeCandidates(actorId, points, mode, options),
    };
  }

  private async route(actorId: string, points: Point[], mode: 'drive' | 'walk'): Promise<RoadRoute | null> {
    const candidates = await this.routeCandidates(actorId, points, mode);
    return candidates[0]?.route ?? null;
  }

  async routeCandidates(
    actorId: string,
    points: Point[],
    mode: 'drive' | 'walk',
    options: RouteRequestOptions = {},
  ): Promise<RouteCandidate[]> {
    const maxWaypoints = options.allowInternalWaypoints ? 6 : 4;
    if (points.length < 2 || points.length > maxWaypoints || points.some(point => !wgs84.safeParse(point).success)) return [];
    const direct = points.slice(1).reduce((sum, point, index) => sum + metresBetween(points[index],point), 0);
    if (direct > maxRoadMetres) return [];
    const cost = points.length + Math.floor(direct / 500000);
    const params: Record<string, string> = {
      waypoints: points.map(([lon, lat]) => `${lat},${lon}`).join('|'), mode, units: 'metric', format: 'geojson',
    };
    if(mode==='drive'){
      params.traffic='approximated';
      if(points.length===6&&options.allowInternalWaypoints)params.intermediate_waypoint_mode='through_stop';
    }
    if (mode === 'drive' && options.preference === 'short') {
      params.type = 'short';
    }
    const raw = await this.request(actorId, '/v1/routing', params, cost, direct >= 200000 ? 15000 : 3500);
    if (raw === null) return [];
    const parsed = routeSchema.safeParse(raw);
    if (!parsed.success) throw upstreamUnavailable();
    const features = parsed.data.features;
    if (!features.length) return [];
    const maxDistance = Math.max(...features.map(item => item.properties.distance));
    const remaining = points.length - 1 + Math.floor(maxDistance / 500000) - cost;
    if (remaining > 0) await this.reserve(actorId, remaining);
    const snapLimit = mode === 'walk' ? 45 : direct >= 200000 ? 500 : 75;
    const variant = options.preference === 'short' ? 'short' : 'balanced';
    const candidates: RouteCandidate[] = [];
    for (const [featureIndex, feature] of features.entries()) {
      const { properties: metrics, geometry } = feature;
      if (metrics.mode !== mode || geometry.coordinates.length !== points.length - 1 || metrics.legs.length !== points.length - 1 ||
          metrics.waypoints.length !== points.length || metrics.waypoints.some((waypoint, i) =>
            waypoint.original_index !== i || metresBetween(waypoint.location, points[i]) > snapLimit)) {
        continue;
      }
      if (geometry.coordinates.some((segment,i) => {
        const start = segment[0], end = segment.at(-1)!;
        return metresBetween(start,points[i])>snapLimit || metresBetween(end,points[i+1])>snapLimit ||
          metresBetween(start,metrics.waypoints[i].location)>snapLimit || metresBetween(end,metrics.waypoints[i+1].location)>snapLimit;
      })) {
        continue;
      }
      candidates.push({
        provider: 'geoapify',
        variant: featureIndex === 0 ? variant : `${variant}-alt-${featureIndex}`,
        route: {
          metres: Math.ceil(metrics.distance),
          seconds: Math.ceil(metrics.time),
          lines: geometry.coordinates,
          legs: metrics.legs.map(leg => ({ metres: Math.ceil(leg.distance), seconds: Math.ceil(leg.time) })),
        },
      });
    }
    if(mode==='drive')rankDriveRoutes(candidates,points,options);
    return candidates;
  }
}
