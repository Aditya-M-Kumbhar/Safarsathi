import { z } from 'zod';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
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
const maxInFlight = 5;
const maxWaiting = 24;
const queueTimeoutMs = 8500;
const fetchSpacingMs = 225;
const actorMinuteCredits = 45;
const guestMinuteCredits = 90;
type Waiting = { ready: () => void; timer: ReturnType<typeof setTimeout> };
type KeyReservation = { scope: string; credits: number };

export type GeoBudget = { daily: number; guestDaily: number; primaryDaily?: number };

export class Geoapify {
  private running = 0;
  private readonly waiting: Waiting[] = [];
  private fetchTurn = Promise.resolve();
  private nextFetchAt = 0;
  private readonly keys: string[];
  private readonly keyScopes: string[];
  private readonly pausedUntil: number[];
  constructor(private readonly db: Database, key: string, private readonly transport = fetch,
    private readonly budget: GeoBudget = defaultGeoBudget, fallbackKeys: string | string[] = []) {
    const extras = Array.isArray(fallbackKeys) ? fallbackKeys : fallbackKeys ? [fallbackKeys] : [];
    this.keys = [...new Set([key, ...extras])];
    this.keyScopes = this.keys.map(apiKey => 'geoapify-key:' + createHash('sha256').update(apiKey).digest('hex'));
    this.pausedUntil = this.keys.map(() => 0);
  }

  private async reserve(actorId: string | null, cost: number, key?: KeyReservation): Promise<Date | null> {
    const guest = actorId?.startsWith('guest:') ?? false;
    if (actorId && (cost > this.budget.daily || cost > actorMinuteCredits || (guest && cost > Math.min(this.budget.guestDaily, guestMinuteCredits)))) throw quota();
    try {
      // A full key leaves the application budget untouched. A full application bucket
      // rolls back the key reservation through the positive-usage constraint.
      // On the first day of tracking, count any earlier unattributed use against each key.
      const { rows: [result] } = await this.db.query<{ key_day: Date | null }>(`WITH windows AS (
        SELECT date_trunc('day',statement_timestamp(),'UTC') AS daily,
               date_trunc('minute',statement_timestamp()) AS minute
      ), existing_opening AS (
        SELECT used-1 AS credits FROM route_credits JOIN windows ON window_start=daily
        WHERE window_scope='geoapify-opening-balance' AND $6::text IS NOT NULL
      ), new_opening AS (
        INSERT INTO route_credits(window_scope,window_start,used)
        SELECT 'geoapify-opening-balance',daily,1+coalesce((SELECT used FROM route_credits
          WHERE window_scope='day' AND window_start=daily),0)
        FROM windows WHERE $6 IS NOT NULL AND NOT EXISTS (SELECT FROM existing_opening)
        ON CONFLICT (window_scope,window_start) DO UPDATE SET used=route_credits.used
        RETURNING used-1 AS credits
      ), opening AS (
        SELECT credits FROM existing_opening UNION ALL SELECT credits FROM new_opening
      ), key_reservation AS (
        INSERT INTO route_credits(window_scope,window_start,used)
        SELECT $6::text,daily,credits+$7::integer FROM windows CROSS JOIN opening
        WHERE $7<=$8::integer-credits
        ON CONFLICT (window_scope,window_start) DO UPDATE SET used=route_credits.used+$7::integer
          WHERE route_credits.used <= $8::integer-$7::integer
        RETURNING window_start
      ), buckets AS (
        SELECT bucket.* FROM windows CROSS JOIN LATERAL (VALUES
          ('day', daily, $3::integer, false, 1),
          ($2::text, minute, ${actorMinuteCredits}, false, 2),
          ('autocomplete-day', daily, $4::integer, true, 3),
          ('autocomplete-minute', minute, ${guestMinuteCredits}, true, 4)
        ) AS bucket(scope, starts_at, credit_limit, guest_only, priority)
        WHERE $2 IS NOT NULL AND (NOT guest_only OR $5::boolean)
          AND ($6 IS NULL OR EXISTS (SELECT FROM key_reservation))
      ), applied AS (
        INSERT INTO route_credits(window_scope,window_start,used)
        SELECT scope,starts_at,$1::integer FROM buckets ORDER BY priority
        ON CONFLICT (window_scope,window_start) DO UPDATE SET used = CASE
          WHEN route_credits.used <= (SELECT credit_limit FROM buckets WHERE scope=EXCLUDED.window_scope) - EXCLUDED.used
          THEN route_credits.used + EXCLUDED.used ELSE 0 END
        RETURNING window_scope,used
      ) SELECT (SELECT window_start FROM key_reservation) AS key_day`,
      [cost, actorId ? 'minute:' + actorId : null, this.budget.daily, this.budget.guestDaily, guest,
        key?.scope ?? null, key?.credits ?? 0, this.budget.primaryDaily ?? defaultGeoBudget.primaryDaily]);
      return result.key_day;
    } catch (error) {
      const failure = error as { code?: string; constraint?: string };
      if (failure.code === '23514' && failure.constraint === 'route_credits_used_check') throw quota();
      throw error;
    }
  }

  private async takeSlot() {
    if (this.running < maxInFlight) {
      this.running++;
      return;
    }
    if (this.waiting.length >= maxWaiting) throw quota();
    await new Promise<void>((ready, reject) => {
      const entry: Waiting = { ready, timer: setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        reject(quota());
      }, queueTimeoutMs) };
      this.waiting.push(entry);
    });
  }

  private releaseSlot() {
    const entry = this.waiting.shift();
    if (!entry) {
      this.running--;
      return;
    }
    clearTimeout(entry.timer);
    entry.ready();
  }

  private async fetchWithKey(keyIndex: number, endpoint: string, params: Record<string, string>, timeout: number) {
    // Pace each outbound attempt, including retries on another configured key.
    const turn = this.fetchTurn.then(async () => {
      const remaining = this.nextFetchAt - performance.now();
      if (remaining > 0) await delay(Math.ceil(remaining));
      this.nextFetchAt = performance.now() + fetchSpacingMs;
    });
    this.fetchTurn = turn;
    await turn;
    if (Date.now() < this.pausedUntil[keyIndex]) return null;
    const url = new URL(endpoint, 'https://api.geoapify.com');
    url.search = new URLSearchParams({ ...params, apiKey: this.keys[keyIndex] }).toString();
    return this.transport(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  }

  private async request(actorId: string, endpoint: string, params: Record<string, string>, cost: number, timeout = 3500, heldCredits = cost) {
    if (this.pausedUntil.every(until => Date.now() < until)) throw upstreamUnavailable();
    await this.takeSlot();
    try {
      if (this.pausedUntil.every(until => Date.now() < until)) throw upstreamUnavailable();
      let applicationReserved = false;
      let keyFull = false;
      for (let i = 0; i < this.keys.length; i++) {
        if (Date.now() < this.pausedUntil[i]) continue;
        const scope = this.keyScopes[i];
        const day = await this.reserve(applicationReserved ? null : actorId, cost, { scope, credits: heldCredits });
        if (!day) {
          keyFull = true;
          continue;
        }
        applicationReserved = true;
        let reply: Response | null;
        try {
          reply = await this.fetchWithKey(i, endpoint, params, timeout);
        } catch {
          this.pausedUntil[i] = Date.now() + 5000;
          continue;
        }
        if (!reply) continue;
        if ([401, 402, 403, 429].includes(reply.status)) {
          this.pausedUntil[i] = Date.now() + (reply.status === 429 ? 30000 : 300000);
          await reply.body?.cancel().catch(() => undefined);
          continue;
        }
        if (reply.status === 400 || reply.status === 404 || reply.status === 422) {
          if (endpoint === '/v1/routing') return {data:null,scope,day};
        }
        if (!reply.ok) {
          this.pausedUntil[i] = Date.now() + 5000;
          await reply.body?.cancel().catch(() => undefined);
          if (reply.status === 408 || reply.status >= 500) continue;
          throw upstreamUnavailable();
        }
        try { return {data: await reply.json() as unknown,scope,day}; }
        catch { this.pausedUntil[i] = Date.now() + 5000; }
      }
      if (!applicationReserved && keyFull) throw quota();
      throw upstreamUnavailable();
    } finally { this.releaseSlot(); }
  }

  async autocomplete(actorId: string, text: string, country?: string): Promise<RoadPlace[]> {
    const {data: raw} = await this.request(actorId, '/v1/geocode/autocomplete', { text, format: 'geojson', limit: '5',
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
    const {data:raw}=await this.request(actorId,'/v1/geocode/reverse',{lon:String(point[0]),lat:String(point[1]),format:'geojson',limit:'1'},1);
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
    // The road distance is only known after the response. Hold the maximum
    // supported route cost on the selected key until it can be reconciled.
    const heldCredits = Math.max(cost, points.length - 1 + Math.floor(maxRoadMetres / 500000));
    const {data:raw,scope,day} = await this.request(actorId, '/v1/routing', params, cost, direct >= 200000 ? 15000 : 3500, heldCredits);
    if (raw === null) return [];
    const parsed = routeSchema.safeParse(raw);
    if (!parsed.success) throw upstreamUnavailable();
    const features = parsed.data.features;
    if (!features.length) return [];
    const maxDistance = Math.max(...features.map(item => item.properties.distance));
    const remaining = points.length - 1 + Math.floor(maxDistance / 500000) - cost;
    const release = heldCredits - cost - Math.max(0, remaining);
    if (release > 0) await this.db.query('UPDATE route_credits SET used=used-$3 WHERE window_scope=$1 AND window_start=$2', [scope,day,release])
      .catch(() => console.error(JSON.stringify({problem:'geoapify_key_reservation_release_failed'})));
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
