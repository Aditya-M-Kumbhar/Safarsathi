import type { Point, RoadRoute } from '../contracts/road.ts';
import { wrapLongitude } from './geometry.ts';

const earthRadiusM = 6371008.8;
const degToRad = Math.PI / 180;

function perpendicularDistanceMetres(point: Point, start: Point, end: Point, cosLat: number): number {
  const latScale = degToRad * earthRadiusM;
  const lonScale = cosLat * latScale;
  const px = wrapLongitude(point[0] - start[0]) * lonScale;
  const py = (point[1] - start[1]) * latScale;
  const dx = wrapLongitude(end[0] - start[0]) * lonScale;
  const dy = (end[1] - start[1]) * latScale;
  const spanSq = dx * dx + dy * dy;
  if (spanSq === 0) return Math.hypot(px, py);
  const t = Math.min(1, Math.max(0, (px * dx + py * dy) / spanSq));
  return Math.hypot(px - t * dx, py - t * dy);
}

/**
 * Iterative Ramer-Douglas-Peucker polyline simplification (stack-based to avoid recursion
 * overflow on long intercity routes). Always preserves the exact first and last points.
 */
export function simplifyLine(line: readonly Point[], toleranceMetres: number): Point[] {
  if (line.length <= 2 || toleranceMetres <= 0) return [...line];

  const keep = new Uint8Array(line.length);
  keep[0] = 1;
  keep[line.length - 1] = 1;

  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    if (last - first <= 1) continue;

    const start = line[first];
    const end = line[last];
    const cosLat = Math.max(0.01, Math.cos(((start[1] + end[1]) * 0.5) * degToRad));

    let maxDistance = -1;
    let maxIndex = -1;
    for (let i = first + 1; i < last; i++) {
      const distance = perpendicularDistanceMetres(line[i], start, end, cosLat);
      if (distance > maxDistance) {
        maxDistance = distance;
        maxIndex = i;
      }
    }

    if (maxDistance > toleranceMetres && maxIndex !== -1) {
      keep[maxIndex] = 1;
      stack.push([first, maxIndex], [maxIndex, last]);
    }
  }

  const simplified: Point[] = [];
  for (let i = 0; i < line.length; i++) {
    if (keep[i]) simplified.push(line[i]);
  }
  return simplified.length >= 2 ? simplified : [line[0], line[line.length - 1]];
}

/**
 * Choose a conservative simplification tolerance for driving routes that dramatically
 * reduces payload/storage size while staying far below RideNSync's 1,000 m corridor radius.
 * Walking routes are never simplified so pedestrian turns remain exact.
 */
export function routeSimplificationTolerance(metres: number, mode: 'drive' | 'walk'): number {
  if (mode === 'walk') return 0;
  if (metres >= 300_000) return 20;
  if (metres >= 50_000) return 10;
  return 4;
}

/** Simplify route geometry while preserving exact metrics, legs and endpoints. */
export function simplifyRoute(route: RoadRoute, mode: 'drive' | 'walk'): RoadRoute {
  const tolerance = routeSimplificationTolerance(route.metres, mode);
  if (tolerance <= 0) return route;
  return {
    metres: route.metres,
    seconds: route.seconds,
    legs: route.legs,
    lines: route.lines.map(line => simplifyLine(line, tolerance)),
  };
}
