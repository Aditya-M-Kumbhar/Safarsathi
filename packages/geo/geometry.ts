import type { Point } from '../contracts/road.ts';

const earthRadiusM = 6371008.8;
const rad = (angle: number) => angle * Math.PI / 180;

export function metresBetween(a: Point, b: Point) {
  const delta = Math.sin(rad(b[1] - a[1]) / 2) ** 2 +
    Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.sqrt(Math.min(1, delta)));
}

export function projections(lines: readonly Point[][], target: Point, radius: number) {
  const result: { metresFromPath: number; progress: number; point: Point }[] = [];
  let progress = 0;
  const local = (p: Point) => [rad(p[0] - target[0]) * Math.cos(rad(target[1])) * earthRadiusM,
    rad(p[1] - target[1]) * earthRadiusM];
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = local(line[i - 1]);
      const [bx, by] = local(line[i]);
      const dx = bx - ax;
      const dy = by - ay;
      const span = dx * dx + dy * dy;
      if (span === 0) continue;
      const fraction = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / span));
      const distance = Math.hypot(ax + fraction * dx, ay + fraction * dy);
      const length = metresBetween(line[i - 1], line[i]);
      if (distance <= radius) {
        const [fromLon, fromLat] = line[i - 1];
        const [toLon, toLat] = line[i];
        result.push({ metresFromPath: distance, progress: progress + length * fraction,
          point: [fromLon + (toLon - fromLon) * fraction, fromLat + (toLat - fromLat) * fraction] });
      }
      progress += length;
    }
  }
  return result;
}
