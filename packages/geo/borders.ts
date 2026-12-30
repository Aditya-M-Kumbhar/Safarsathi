import supplements from './country-supplements.json' with { type: 'json' };
import borderData from './country-borders.json' with { type: 'json' };
import type { Point } from '../contracts/road.ts';
import { metresBetween, wrapLongitude } from './geometry.ts';

type Bounds = [number, number, number, number];
type PackedRing = number[];
type PackedPolygon = PackedRing[];
interface PackedCountry {
  b: Bounds;
  p: PackedPolygon[];
}

const merged={...borderData} as unknown as Record<string,PackedCountry>;
for(const [code,parts] of Object.entries(supplements as unknown as Record<string,PackedCountry[]>)){
  const original=merged[code];
  const boxes=[original,...parts].map(part=>part.b);
  merged[code]={b:[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))],p:[...original.p,...parts.flatMap(part=>part.p)]};
}
const countries = Object.entries(merged).map(([code, entry]) => ({
  code,
  bounds: entry.b,
  polygons: entry.p,
}));
const countryByCode = new Map(countries.map(entry => [entry.code, entry]));

function inRing(lon: number, lat: number, flat: PackedRing) {
  let inside = false;
  for (let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2) {
    const xi = flat[i];
    const yi = flat[i + 1];
    const xj = flat[j];
    const yj = flat[j + 1];
    if (((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function insideCountry(lon: number, lat: number, entry: { bounds: Bounds; polygons: PackedPolygon[] }) {
  const [west, south, east, north] = entry.bounds;
  if (lon < west || lon > east || lat < south || lat > north) return false;
  for (const rings of entry.polygons) {
    if (!inRing(lon, lat, rings[0])) continue;
    let inHole = false;
    for (let h = 1; h < rings.length; h++) {
      if (inRing(lon, lat, rings[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

/** Returns the lowercase ISO 3166-1 alpha-2 country code containing the point, or null if over water/unmatched. */
export function countryAt([lon, lat]: Point): string | null {
  for (const entry of countries) {
    if (insideCountry(lon, lat, entry)) return entry.code;
  }
  return null;
}

/** Returns true when the given point lies strictly inside the named country polygon. */
export function pointInCountry([lon, lat]: Point, code: string): boolean {
  const entry = countryByCode.get(code.toLowerCase());
  return entry ? insideCountry(lon, lat, entry) : false;
}

function routeBounds(lines: readonly Point[][]): Bounds {
  let west = 180;
  let south = 90;
  let east = -180;
  let north = -90;
  for (const line of lines) {
    for (const [lon, lat] of line) {
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  return [west, south, east, north];
}

function boundsOverlap(a: Bounds, b: Bounds) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * Sample points along a route at roughly `sampleStepMetres` intervals, subdividing long
 * straight segments so border crossings can never jump between vertices undetected.
 */
function sampleRoutePoints(lines: readonly Point[][], sampleStepMetres = 1000): Point[] {
  const sampled: Point[] = [];
  for (const line of lines) {
    if (!line.length) continue;
    sampled.push(line[0]);
    let carry = 0;
    for (let i = 1; i < line.length; i++) {
      const from = line[i - 1];
      const to = line[i];
      const length = metresBetween(from, to);
      if (length <= 0) continue;
      if (carry + length >= sampleStepMetres) {
        let offset = sampleStepMetres - carry;
        const deltaLon = wrapLongitude(to[0] - from[0]);
        const deltaLat = to[1] - from[1];
        while (offset <= length) {
          const t = offset / length;
          sampled.push([wrapLongitude(from[0] + deltaLon * t), from[1] + deltaLat * t]);
          offset += sampleStepMetres;
        }
        carry = length - (offset - sampleStepMetres);
      } else {
        carry += length;
      }
    }
    sampled.push(line.at(-1)!);
  }
  return sampled;
}

export interface RouteBorderAnalysis {
  originCountry: string | null;
  destinationCountry: string | null;
  domesticRequired: boolean;
  allowedCountries: string[];
  crossedCountries: string[];
  foreignCountries: string[];
  foreignSamples: { country: string; point: Point; count: number }[];
  valid: boolean;
}

export interface RouteBorderOptions {
  expectedCountry?: string;
  allowInternational?: boolean;
  domesticOnly?: boolean;
  sampleStepMetres?: number;
  minConsecutiveForeignSamples?: number;
}

/**
 * Inspect full route geometry against country polygons to detect unexpected border crossings.
 *
 * Points over water or generalized coastal strips (where no country polygon matches) are
 * intentionally ignored so coastal highways and bridges (e.g. Mumbai, Goa) never trigger
 * false positives. Requiring `minConsecutiveForeignSamples` (default 2 at 1 km spacing)
 * avoids false positives from slight Natural Earth border-line generalization.
 */
export function analyzeRouteBorders(
  lines: readonly Point[][],
  endpoints: { origin: Point; destination: Point },
  options: RouteBorderOptions = {},
): RouteBorderAnalysis {
  const originCountry = countryAt(endpoints.origin);
  const destinationCountry = countryAt(endpoints.destination);
  const expected = options.expectedCountry?.toLowerCase();

  const resolvedOrigin = originCountry ?? (expected && !destinationCountry ? expected : null);
  const resolvedDestination = destinationCountry ?? (expected && !originCountry ? expected : null);
  const sameCountry = Boolean(
    (resolvedOrigin && resolvedDestination && resolvedOrigin === resolvedDestination) ||
    (expected && (!originCountry || originCountry === expected) && (!destinationCountry || destinationCountry === expected)),
  );
  const domesticRequired = options.allowInternational
    ? false
    : options.domesticOnly ?? sameCountry;

  const allowedSet = new Set<string>();
  if (originCountry) allowedSet.add(originCountry);
  if (destinationCountry) allowedSet.add(destinationCountry);
  if (domesticRequired && expected && !originCountry && !destinationCountry) allowedSet.add(expected);
  const allowedCountries = [...allowedSet];

  if (!lines.length || !domesticRequired) {
    return {
      originCountry,
      destinationCountry,
      domesticRequired,
      allowedCountries,
      crossedCountries: [],
      foreignCountries: [],
      foreignSamples: [],
      valid: true,
    };
  }

  const bbox = routeBounds(lines);
  // Pre-filter to only countries whose bounding box overlaps the route and are not allowed.
  const candidates = countries.filter(entry => !allowedSet.has(entry.code) && boundsOverlap(bbox, entry.bounds));
  if (!candidates.length) {
    return {
      originCountry,
      destinationCountry,
      domesticRequired,
      allowedCountries,
      crossedCountries: [],
      foreignCountries: [],
      foreignSamples: [],
      valid: true,
    };
  }

  const sampleStep = options.sampleStepMetres ?? 1000;
  const minConsecutive = options.minConsecutiveForeignSamples ?? 2;
  const samples = sampleRoutePoints(lines, sampleStep);
  const foreignCounts = new Map<string, { point: Point; count: number }>();
  const confirmedForeign = new Set<string>();
  let currentForeign: string | null = null;
  let consecutive = 0;

  for (const point of samples) {
    let matched: string | null = null;
    for (const candidate of candidates) {
      if (insideCountry(point[0], point[1], candidate)) {
        matched = candidate.code;
        break;
      }
    }
    if (matched) {
      if (matched === currentForeign) {
        consecutive++;
      } else {
        currentForeign = matched;
        consecutive = 1;
      }
      const existing = foreignCounts.get(matched);
      if (existing) {
        existing.count++;
      } else {
        foreignCounts.set(matched, { point, count: 1 });
      }
      if (consecutive >= minConsecutive) {
        confirmedForeign.add(matched);
      }
    } else {
      currentForeign = null;
      consecutive = 0;
    }
  }

  const foreignCountries = [...confirmedForeign].sort();
  const crossedCountries = [...foreignCounts.keys()].sort();
  const foreignSamples = foreignCountries.map(code => {
    const entry = foreignCounts.get(code)!;
    return { country: code, point: entry.point, count: entry.count };
  });

  return {
    originCountry,
    destinationCountry,
    domesticRequired,
    allowedCountries,
    crossedCountries,
    foreignCountries,
    foreignSamples,
    valid: foreignCountries.length === 0,
  };
}
