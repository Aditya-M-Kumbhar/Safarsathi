import {metresBetween} from '../../packages/geo/geometry.ts';
import { z } from 'zod';
import { maxRoadMetres, maxRoadSeconds, wgs84, type Point, type RoadRoute, type RoutingPort } from '../../packages/contracts/road.ts';
import { countryMap } from '../../packages/geo/countries.ts';
import { analyzeRouteBorders, countryAt, type RouteBorderAnalysis } from '../../packages/geo/borders.ts';
import { simplifyRoute } from '../../packages/geo/simplify.ts';
import type { Database } from './db.ts';
import { DomainError } from './market.ts';

export type RoutePreference = 'balanced' | 'short';

export interface RouteRequestOptions {
  /** Require route geometry to stay within the origin/destination country. */
  domesticOnly?: boolean;
  /** Explicitly permit crossing international borders even for same-country endpoints. */
  allowInternational?: boolean;
  /** Optional ISO 3166-1 alpha-2 country code from user context. */
  expectedCountry?: string;
  /** Routing preference hint for providers that support it (e.g. Geoapify `type=short`). */
  preference?: RoutePreference;
  /** Internal flag when requesting multi-waypoint domestic corridor detours. */
  allowInternalWaypoints?: boolean;
}

export interface RouteCandidate {
  route: RoadRoute;
  provider: string;
  variant: string;
}

export interface RoutingProvider {
  readonly name: string;
  readonly supportsShortPreference?: boolean;
  readonly supportsTraffic?: boolean;
  preferredFor?(points:Point[]):boolean;
  route(points: Point[], mode: 'drive' | 'walk', options?: RouteRequestOptions): Promise<RouteCandidate[]>;
}

export interface RoutePersistence {
  get(key: string): Promise<{ route: RoadRoute; alternative?:RoadRoute; ttlMs: number } | null>;
  set(key: string, provider: string, mode: 'drive' | 'walk', route: RoadRoute, ttlMs: number, alternative?:RoadRoute): Promise<void>;
}

/** PostgreSQL-backed L2 route cache that survives restarts and stretches free API quotas. */
export function postgresRoutePersistence(db: Database, log: (entry: Record<string, unknown>) => void = entry => console.warn(JSON.stringify(entry))): RoutePersistence {
  return {
    async get(key: string) {
      try {
        const result = await db.query<{ route: RoadRoute & {alternative?:RoadRoute}; remaining_ms: number }>(
          `SELECT route, GREATEST(0, EXTRACT(EPOCH FROM (expires_at - clock_timestamp())) * 1000)::float8 AS remaining_ms
           FROM route_cache WHERE cache_key = $1 AND expires_at > clock_timestamp()`,
          [key],
        );
        const row = result.rows[0];
        if (!row || row.remaining_ms <= 0) return null;
        const {alternative,...route}=row.route;
        return {route,alternative, ttlMs: row.remaining_ms };
      } catch (error) {
        log({ operation: 'route_cache_read_failed', error: (error as Error).name });
        return null;
      }
    },
    async set(key: string, provider: string, mode: 'drive' | 'walk', route: RoadRoute, ttlMs: number, alternative?:RoadRoute) {
      try {
        const seconds = Math.max(1, Math.floor(ttlMs / 1000));
        await db.query(
          `INSERT INTO route_cache(cache_key, provider, mode, route, expires_at)
           VALUES ($1, $2, $3, $4::jsonb, clock_timestamp() + ($5::int * interval '1 second'))
           ON CONFLICT (cache_key) DO UPDATE SET
             provider = EXCLUDED.provider,
             mode = EXCLUDED.mode,
             route = EXCLUDED.route,
             expires_at = EXCLUDED.expires_at,
             created_at = now()`,
          [key, provider, mode, JSON.stringify(alternative?{...route,alternative}:route), seconds],
        );
      } catch (error) {
        log({ operation: 'route_cache_write_failed', error: (error as Error).name });
      }
    },
  };
}

export class SharedRouteCache {
  readonly alternatives=new WeakMap<RoadRoute,RoadRoute>();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<RoadRoute | null>>();
  private readonly pendingWrites = new Set<Promise<void>>();
  private readonly maxEntries: number;
  private readonly persistence?: RoutePersistence;

  constructor(maxEntries = 512, persistence?: RoutePersistence) {
    this.maxEntries = maxEntries;
    this.persistence = persistence;
  }

  get(key: string): { hit: true; value: RoadRoute | null } | { hit: false } {
    const entry = this.cache.get(key);
    if (!entry) return { hit: false };
    if (entry.expires <= Date.now()) {
      this.cache.delete(key);
      return { hit: false };
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return { hit: true, value: entry.value };
  }

  async getPersistent(key: string, maxMemoryTtlMs: number): Promise<RoadRoute | null> {
    if (!this.persistence) return null;
    const persistence=this.persistence;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const stored=await Promise.race([
      Promise.resolve().then(()=>persistence.get(key)).catch(()=>null),
      new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),500);})
    ]).finally(()=>clearTimeout(timer));
    if (!stored || !Number.isFinite(stored.ttlMs)||stored.ttlMs<=0||!isValidGeometry(stored.route)) return null;
    if(stored.alternative&&isValidGeometry(stored.alternative))this.alternatives.set(stored.route,stored.alternative);
    this.set(key, stored.route, Math.min(maxMemoryTtlMs, stored.ttlMs));
    return stored.route;
  }

  set(key: string, value: RoadRoute | null, ttlMs: number) {
    if (ttlMs <= 0) return;
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { expires: Date.now() + ttlMs, value });
  }

  persist(key: string, provider: string, mode: 'drive' | 'walk', route: RoadRoute, ttlMs: number) {
    if (!this.persistence || ttlMs <= 0 || this.pendingWrites.size>=32) return;
    // Fire-and-forget so L2 write latency never slows down the routing response.
    const persistence=this.persistence;
    const write = Promise.resolve().then(()=>persistence.set(key, provider, mode, route, ttlMs,this.alternatives.get(route))).catch(()=>undefined).finally(() => {
      this.pendingWrites.delete(write);
    });
    this.pendingWrites.add(write);
  }

  async flush() {
    await Promise.allSettled([...this.pendingWrites]);
  }

  getInflight(key: string) {
    return this.inflight.get(key);
  }

  setInflight(key: string, promise: Promise<RoadRoute | null>) {
    this.inflight.set(key, promise);
  }

  deleteInflight(key: string) {
    this.inflight.delete(key);
  }

  clear() {
    this.cache.clear();
  }
}

export interface SmartRouterOptions {
  providers: readonly RoutingProvider[];
  cache?: SharedRouteCache;
  cacheTtlDriveMs?: number;
  cacheTtlTrafficMs?: number;
  cacheTtlWalkMs?: number;
  persistentTtlDriveMs?: number;
  persistentTtlWalkMs?: number;
  maxCacheEntries?: number;
  log?: (entry: Record<string, unknown>) => void;
}

export const noDomesticRouteError = (countryCode?: string | null) => {
  const name = countryCode ? countryMap[countryCode]?.name : undefined;
  return new DomainError(
    422,
    'NO_DOMESTIC_ROUTE',
    name
      ? `A road route staying within ${name} could not be found between these locations. Try adjusting your pickup or drop-off points.`
      : 'A domestic road route could not be found between these locations. Try adjusting your pickup or drop-off points.',
  );
};

// Verified domestic Indian highway waypoints across the Siliguri Corridor (NH-27)
// staying south of Nepal (via Kishanganj) and north of Bangladesh (via Siliguri).
const INDIA_NE_CORRIDOR_PRIMARY: readonly Point[] = [
  [88.3953, 26.7271], // Siliguri, West Bengal (NH-27)
  [87.9480, 26.1010], // Kishanganj, Bihar (NH-27)
];
const INDIA_NE_CORRIDOR_FALLBACK: readonly Point[] = [
  [87.9480, 26.1010], // Kishanganj, Bihar (NH-27)
];
// Extra anchor for southern NE states (e.g. Tripura, Mizoram, Barak Valley) so the route
// goes north through Assam rather than west across Sylhet, Bangladesh.
const INDIA_NE_ASSAM_CORRIDOR: readonly Point[] = [
  [91.6951, 26.1878], // Guwahati, Assam (NH-27)
  [88.3953, 26.7271], // Siliguri, West Bengal (NH-27)
  [87.9480, 26.1010], // Kishanganj, Bihar (NH-27)
];

/**
 * Decode a Google-encoded polyline (precision 5) or Valhalla polyline (precision 6)
 * into `[lon, lat]` WGS84 coordinates.
 */
export function decodePolyline(encoded: string, precision = 5): Point[] {
  const factor = 10 ** precision;
  const coordinates: Point[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return [];
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return [];
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lon += (result & 1) ? ~(result >> 1) : (result >> 1);

    const point: Point = [lon / factor, lat / factor];
    if (wgs84.safeParse(point).success) coordinates.push(point);
  }
  return coordinates;
}

/** Merge a multi-leg detour route back into a single leg matching the caller's contract. */
export function collapseRouteLegs(route: RoadRoute): RoadRoute {
  const merged: Point[] = [];
  for (const segment of route.lines) {
    for (const point of segment) {
      const previous = merged.at(-1);
      if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) {
        merged.push(point);
      }
    }
  }
  return {
    metres: route.metres,
    seconds: route.seconds,
    lines: merged.length >= 2 ? [merged] : route.lines,
    legs: [{
      metres: route.legs.reduce((sum, leg) => sum + leg.metres, 0) || route.metres,
      seconds: route.legs.reduce((sum, leg) => sum + leg.seconds, 0) || route.seconds,
    }],
  };
}

function isNortheastIndia([lon, lat]: Point) {
  return lon >= 89.6 && lon <= 97.6 && lat >= 21.8 && lat <= 29.6;
}

function isMainlandIndiaWest([lon, lat]: Point) {
  return lon >= 68.0 && lon <= 88.9 && lat >= 6.5 && lat <= 37.2;
}

function domesticCorridorsFor(
  origin: Point,
  destination: Point,
  originCountry: string | null,
  destinationCountry: string | null,
  foreignCountries: readonly string[],
): Point[][] {
  const isIndia = originCountry === 'in' && destinationCountry === 'in';
  if (!isIndia) return [];
  const hitsSouthAsiaBorder = foreignCountries.some(code => code === 'bd' || code === 'np' || code === 'bt');
  if (!hitsSouthAsiaBorder) return [];

  const eastToWest = isNortheastIndia(origin) && isMainlandIndiaWest(destination);
  const westToEast = isMainlandIndiaWest(origin) && isNortheastIndia(destination);
  if (!eastToWest && !westToEast) return [];

  const orient = (anchors: readonly Point[]) => eastToWest ? [...anchors] : [...anchors].reverse();
  const neEndpoint = eastToWest ? origin : destination;
  const corridors: Point[][] = [
    orient(INDIA_NE_CORRIDOR_PRIMARY),
    orient(INDIA_NE_CORRIDOR_FALLBACK),
  ];
  // Southern NE states (e.g. Tripura, Mizoram, south Assam) lie south of Meghalaya (lat < 25.3).
  if (neEndpoint[1] < 25.3) {
    corridors.push(orient(INDIA_NE_ASSAM_CORRIDOR));
  }
  return corridors;
}

function roundCoord(value: number, decimals = 5) {
  return value.toFixed(decimals);
}

function routeCacheKey(
  providerOrder: string,
  points: readonly Point[],
  mode: 'drive' | 'walk',
  options: RouteRequestOptions,
) {
  const precision = 6;
  const coords = points.map(([lon, lat]) => `${roundCoord(lon, precision)},${roundCoord(lat, precision)}`).join('|');
  const flags = [
    providerOrder,
    mode,
    options.preference ?? 'balanced',
    options.allowInternational ? 'intl' : options.domesticOnly ? 'dom' : 'auto',
    options.expectedCountry?.toLowerCase() ?? '-',
  ].join(':');
  return `${flags}#${coords}`;
}

function isValidGeometry(route: RoadRoute) {
  if(!route||!Array.isArray(route.lines)||!Array.isArray(route.legs)||route.lines.length!==route.legs.length)return false;
  if(route.legs.some(l=>!l||!Number.isFinite(l.seconds)||!Number.isFinite(l.metres)||l.seconds<0||l.metres<0))return false;
  if (!Number.isFinite(route.metres) || route.metres < 0 || route.metres > maxRoadMetres) return false;
  if (!Number.isFinite(route.seconds) || route.seconds < 0 || route.seconds > maxRoadSeconds) return false;
  if (!route.lines.length || route.lines.some(line => !Array.isArray(line)||line.length < 2||
      line.some(p=>!Array.isArray(p)||p.length!==2||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>90))) return false;
  return true;
}

interface CacheEntry {
  expires: number;
  value: RoadRoute | null;
}

/**
 * Provider-independent routing orchestrator with:
 * - Parameter-aware LRU caching and in-flight request deduplication
 * - Full-geometry international border-crossing validation
 * - Alternative route selection and domestic corridor recovery
 * - Automatic provider failover without exposing internal errors
 */
export class SmartRouter {
  private readonly providers: readonly RoutingProvider[];
  private readonly store: SharedRouteCache;
  private readonly driveTtl: number;
  private readonly trafficTtl: number;
  private readonly walkTtl: number;
  private readonly persistentDriveTtl: number;
  private readonly persistentWalkTtl: number;
  private readonly log: (entry: Record<string, unknown>) => void;

  constructor(options: SmartRouterOptions) {
    if (!options.providers.length) {
      throw new Error('SmartRouter requires at least one routing provider.');
    }
    this.providers = options.providers;
    this.store = options.cache ?? new SharedRouteCache(options.maxCacheEntries ?? 512);
    this.driveTtl = options.cacheTtlDriveMs ?? 30 * 60_000;
    this.trafficTtl = options.cacheTtlTrafficMs ?? 2 * 60_000;
    this.walkTtl = options.cacheTtlWalkMs ?? 10 * 60_000;
    this.persistentDriveTtl = options.persistentTtlDriveMs ?? 14 * 86_400_000;
    this.persistentWalkTtl = options.persistentTtlWalkMs ?? 7 * 86_400_000;
    this.log = options.log ?? (entry => console.warn(JSON.stringify(entry)));
  }

  /** Returns a `RoutingPort` bound to a specific actor/caller (for per-actor provider budgets). */
  asPort(options: RouteRequestOptions = {}): RoutingPort {
    return {
      alternative:route=>this.store.alternatives.get(route),
      route: (points, mode) => this.route(points, mode, options),
    };
  }

  /** Clear cached routes (useful for tests or operator resets). */
  clearCache() {
    this.store.clear();
  }

  async route(points: Point[], mode: 'drive' | 'walk', options: RouteRequestOptions = {}): Promise<RoadRoute | null> {
    if (points.length < 2 || points.length > (options.allowInternalWaypoints?6:4) || points.some(point => !wgs84.safeParse(point).success)) {
      return null;
    }
    const preferred=this.providers.find(p=>p.preferredFor?.(points));
    const ordered=preferred?[preferred,...this.providers.filter(p=>p!==preferred)]:this.providers;
    const providerOrder = (preferred?'regional-v1:':'')+ordered.map(provider => provider.name+(provider.supportsTraffic?'-traffic':'-static')+'-v5').join(',');
    const key = routeCacheKey(providerOrder, points, mode, options);
    const cached = this.store.get(key);
    if (cached.hit) return cached.value;

    const existing = this.store.getInflight(key);
    if (existing) return existing;

    const memoryTtl = mode === 'walk' ? this.walkTtl : this.driveTtl;
    const pending = (async () => {
      const persisted = await this.store.getPersistent(key, memoryTtl);
      if (persisted) return persisted;

      const result = await this.resolve(points, mode, options,ordered);
      if (!result.route) {this.store.set(key,null,10_000);return null;}

      // Simplify geometry strictly AFTER border validation succeeded on full raw geometry.
      const optimized = simplifyRoute(result.route, mode);
      const alternative=this.store.alternatives.get(result.route);
      if(alternative)this.store.alternatives.set(optimized,alternative);
      const fallback=preferred&&preferred.name!==result.provider;
      const l1Ttl = fallback?60_000:mode === 'walk' ? this.walkTtl : result.trafficAware ? this.trafficTtl : this.driveTtl;
      const l2Ttl = mode === 'walk' ? this.persistentWalkTtl : result.trafficAware ? this.trafficTtl : this.persistentDriveTtl;
      this.store.set(key, optimized, l1Ttl);
      if(!fallback)this.store.persist(key, result.provider, mode, optimized, l2Ttl);
      return optimized;
    })().finally(() => {
      this.store.deleteInflight(key);
    });

    this.store.setInflight(key, pending);
    return pending;
  }

  private validate(route: RoadRoute, origin: Point, destination: Point, options: RouteRequestOptions): RouteBorderAnalysis {
    return analyzeRouteBorders(route.lines, { origin, destination }, {
      expectedCountry: options.expectedCountry,
      allowInternational: options.allowInternational,
      domesticOnly: options.domesticOnly,
    });
  }

  private pickValid(
    candidates: readonly RouteCandidate[],
    origin: Point,
    destination: Point,
    options: RouteRequestOptions,
  ): { valid?: RouteCandidate; rejected?: { candidate: RouteCandidate; analysis: RouteBorderAnalysis } } {
    let firstRejected: { candidate: RouteCandidate; analysis: RouteBorderAnalysis } | undefined;
    for (const candidate of candidates) {
      if (!isValidGeometry(candidate.route)) {
        this.log({
          operation: 'route_invalid_geometry',
          provider: candidate.provider,
          variant: candidate.variant,
          metres: candidate.route.metres,
          seconds: candidate.route.seconds,
        });
        continue;
      }
      const analysis = this.validate(candidate.route, origin, destination, options);
      if (analysis.valid) return { valid: candidate };
      firstRejected ??= { candidate, analysis };
      this.log({
        operation: 'route_border_crossing',
        provider: candidate.provider,
        variant: candidate.variant,
        originCountry: analysis.originCountry,
        destinationCountry: analysis.destinationCountry,
        foreignCountries: analysis.foreignCountries,
        metres: candidate.route.metres,
        seconds: candidate.route.seconds,
      });
    }
    return { rejected: firstRejected };
  }

  private async resolve(
    points: Point[],
    mode: 'drive' | 'walk',
    options: RouteRequestOptions,
    providers:readonly RoutingProvider[],
  ): Promise<{ route: RoadRoute | null; trafficAware: boolean; provider: string }> {
    const origin = points[0];
    const destination = points.at(-1)!;
    let sawBorderRejection: RouteBorderAnalysis | undefined;
    let lastError: unknown;


    for (let providerIndex = 0; providerIndex < providers.length; providerIndex++) {
      const provider = providers[providerIndex];
      try {
        const candidates = await provider.route(points, mode, options);

        if (!candidates.length) {
          continue;
        }
        const picked = this.pickValid(candidates, origin, destination, options);
        if (picked.valid) {
          if(mode==='drive'&&points.length===2&&candidates.length>1){
            const chosen=picked.valid.route;
            const next=this.pickValid(candidates.filter(c=>c.route!==chosen&&c.route.seconds<=chosen.seconds*1.30&&c.route.metres<=chosen.metres*1.12),origin,destination,options);
            if(next.valid)this.store.alternatives.set(chosen,simplifyRoute(next.valid.route,mode));
          }
          return { route: picked.valid.route, trafficAware: Boolean(provider.supportsTraffic), provider: provider.name };
        }
        if (!picked.rejected)throw new DomainError(503,"ROUTING_UNAVAILABLE","The routing service returned an invalid path. Try again.");
        if (picked.rejected) {
          sawBorderRejection = picked.rejected.analysis;

          // For India NE ↔ mainland routes that crossed Bangladesh/Nepal/Bhutan, Geoapify's `type=short`
          // also tends to cross Nepal (verified live), so try the verified domestic corridor first
          // to save latency and API credits; otherwise try `type=short` first.
          const hasCorridorHint = mode === 'drive' && points.length === 2 && domesticCorridorsFor(
            origin,
            destination,
            picked.rejected.analysis.originCountry ?? countryAt(origin),
            picked.rejected.analysis.destinationCountry ?? countryAt(destination),
            picked.rejected.analysis.foreignCountries,
          ).length > 0;

          if (mode === 'drive' && hasCorridorHint) {
            const recovered = await this.tryDomesticCorridors(provider, points, picked.rejected.candidate.route, options, picked.rejected.analysis);
            if (recovered) {
              return { route: recovered, trafficAware: Boolean(provider.supportsTraffic), provider: provider.name };
            }
          }

          // Step 1: Try the same provider's shortest-distance preference when supported.
          if (mode === 'drive' && provider.supportsShortPreference && options.preference !== 'short') {
            try {
              const shortCandidates = await provider.route(points, mode, { ...options, preference: 'short' });
              const shortPicked = this.pickValid(shortCandidates, origin, destination, options);
              if (shortPicked.valid) {
                return { route: shortPicked.valid.route, trafficAware: Boolean(provider.supportsTraffic), provider: provider.name };
              }
            } catch (error) {
              this.log({
                operation: 'route_short_retry_failed',
                provider: provider.name,
                code: error instanceof DomainError ? error.code : undefined,
              });
            }
          }

          // Step 2: For other domestic journeys (or multi-stop routes) crossing a border, try corridor recovery.
          if (mode === 'drive' && !hasCorridorHint) {
            const recovered = await this.tryDomesticCorridors(provider, points, picked.rejected.candidate.route, options, picked.rejected.analysis);
            if (recovered) {
              return { route: recovered, trafficAware: Boolean(provider.supportsTraffic), provider: provider.name };
            }
          }
        }
      } catch (error) {
        lastError = error;
        const isLast = providerIndex === providers.length - 1;
        this.log({
          operation: isLast ? 'route_provider_failed' : 'route_provider_fallback',
          provider: provider.name,
          code: error instanceof DomainError ? error.code : undefined,
          status: error instanceof DomainError ? error.status : undefined,
          nextProvider: isLast ? undefined : providers[providerIndex + 1]?.name,
        });
        // Do not silently retry validation/4xx caller errors against fallback providers.
        if (error instanceof DomainError && error.status < 500 && error.status !== 429) {
          throw error;
        }
      }
    }

    if (sawBorderRejection) {
      const country = sawBorderRejection.originCountry ?? sawBorderRejection.destinationCountry ?? options.expectedCountry ?? null;
      this.log({
        operation: 'route_no_domestic_alternative',
        country,
        foreignCountries: sawBorderRejection.foreignCountries,
      });
      throw noDomesticRouteError(country);
    }

    if (lastError) throw lastError;
    return { route: null, trafficAware: false, provider: this.providers[0].name };
  }

  private async tryDomesticCorridors(
    provider: RoutingProvider,
    points: Point[],
    rejectedRoute: RoadRoute,
    options: RouteRequestOptions,
    analysis: RouteBorderAnalysis,
  ): Promise<RoadRoute | null> {
    if (points.length === 2) {
      const [origin, destination] = points;
      const originCountry = analysis.originCountry ?? countryAt(origin);
      const destinationCountry = analysis.destinationCountry ?? countryAt(destination);
      const corridors = domesticCorridorsFor(origin, destination, originCountry, destinationCountry, analysis.foreignCountries);
      for (const anchors of corridors) {
        try {
          const candidates = await provider.route(
            [origin, ...anchors, destination],
            'drive',
            { ...options, allowInternalWaypoints: true },
          );
          for (const candidate of candidates) {
            const collapsed = collapseRouteLegs(candidate.route);
            if (!isValidGeometry(collapsed)) continue;
            if (this.validate(collapsed, origin, destination, options).valid) {
              return collapsed;
            }
          }
        } catch (error) {
          this.log({
            operation: 'route_domestic_corridor_failed',
            provider: provider.name,
            code: error instanceof DomainError ? error.code : undefined,
          });
        }
      }
      return null;
    }

    // For multi-stop requests (e.g. driver -> pickup -> dropoff -> driver destination),
    // only reroute the specific leg(s) whose geometry crossed a foreign country.
    if (rejectedRoute.lines.length !== points.length - 1 || rejectedRoute.legs.length !== points.length - 1) {
      return null;
    }
    const newLines: Point[][] = [];
    const newLegs: { metres: number; seconds: number }[] = [];
    let totalMetres = 0;
    let totalSeconds = 0;
    let changed = false;

    for (let i = 0; i < points.length - 1; i++) {
      const from = points[i];
      const to = points[i + 1];
      const legLine = rejectedRoute.lines[i];
      const legMetric = rejectedRoute.legs[i];
      const legAnalysis = analyzeRouteBorders([legLine], { origin: from, destination: to }, {
        expectedCountry: options.expectedCountry,
        allowInternational: options.allowInternational,
        domesticOnly: options.domesticOnly,
      });
      if (legAnalysis.valid) {
        newLines.push(legLine);
        newLegs.push(legMetric);
        totalMetres += legMetric.metres;
        totalSeconds += legMetric.seconds;
        continue;
      }
      const fixedLeg = await this.tryDomesticCorridors(
        provider,
        [from, to],
        { lines: [legLine], legs: [legMetric], metres: legMetric.metres, seconds: legMetric.seconds },
        options,
        legAnalysis,
      );
      if (!fixedLeg) return null;
      changed = true;
      newLines.push(fixedLeg.lines[0]);
      newLegs.push(fixedLeg.legs[0]);
      totalMetres += fixedLeg.metres;
      totalSeconds += fixedLeg.seconds;
    }

    return changed ? { lines: newLines, legs: newLegs, metres: totalMetres, seconds: totalSeconds } : null;
  }
}

export const providerNameSchema = z.enum(['geoapify', 'google', 'valhalla']);
export type RoutingProviderName = z.infer<typeof providerNameSchema>;

export function rankDriveRoutes(results:RouteCandidate[],points:Point[],options:RouteRequestOptions,penalties=new Map<RoadRoute,number>()){
  if(results.length<2)return;
  const score=({route}:RouteCandidate)=>{
    const snap=route.lines.reduce((sum,line,i)=>sum+metresBetween(line[0],points[i])+metresBetween(line.at(-1)!,points[i+1]),0);
    if(options.preference==='short')return route.metres+snap;
    return route.seconds+route.metres*0.012+snap*0.6+(penalties.get(route)??0);
  };
  const best=Math.min(...results.map(score));
  const tolerance=options.preference==='short'?0:Math.min(45,best*0.015);
  const rank=(c:RouteCandidate)=>score(c)<=best+tolerance?best:score(c);
  results.sort((a,b)=>rank(a)-rank(b)||a.route.metres-b.route.metres||score(a)-score(b)||
    JSON.stringify(a.route.lines).localeCompare(JSON.stringify(b.route.lines),'en'));
}
