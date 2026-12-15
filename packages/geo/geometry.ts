import type { Point } from '../contracts/road.ts';

const earthRadiusM = 6371008.8;
const rad = (angle: number) => angle * Math.PI / 180;
export const wrapLongitude = (lon: number) => lon >= -180 && lon <= 180 ? lon : ((lon + 180) % 360 + 360) % 360 - 180;

export function pathLength(lines: readonly Point[][]) {
  return lines.reduce((total, line) => total + line.slice(1).reduce((sum, point, index) =>
    sum + metresBetween(line[index],point),0),0);
}

export function metresBetween(a: Point, b: Point) {
  const delta = Math.sin(rad(b[1] - a[1]) / 2) ** 2 +
    Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.sqrt(Math.min(1, delta)));
}

export function routeSegments(lines: readonly Point[][]) {
  const segments: { from:Point; deltaLon:number; deltaLat:number; length:number; start:number }[] = [];
  let progress = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const from = line[i-1], to = line[i];
      const length = metresBetween(from,to);
      if (length > 0) segments.push({ from,deltaLon:wrapLongitude(to[0]-from[0]),deltaLat:to[1]-from[1],length,start:progress });
      progress += length;
    }
  }
  return segments;
}

export function projectSegments(segments: ReturnType<typeof routeSegments>, target: Point, radius: number) {
  const result: { metresFromPath: number; progress: number; point: Point }[] = [];
  const latitudeScale = rad(1)*earthRadiusM;
  const longitudeScale = Math.cos(rad(target[1]))*latitudeScale;
  for (const { from:[lon,lat],deltaLon,deltaLat,length,start } of segments) {
    const ay = (lat-target[1])*latitudeScale;
    const dy = deltaLat*latitudeScale;
    if (Math.min(ay,ay+dy)>radius || Math.max(ay,ay+dy)<-radius) continue;
    const ax = wrapLongitude(lon-target[0])*longitudeScale;
    const dx = deltaLon*longitudeScale;
    const span = dx*dx+dy*dy;
    if (span===0 || Math.min(ax,ax+dx)>radius || Math.max(ax,ax+dx)<-radius) continue;
    const fraction = Math.min(1,Math.max(0,-(ax*dx+ay*dy)/span));
    const distance = Math.hypot(ax+fraction*dx,ay+fraction*dy);
    if (distance<=radius) result.push({ metresFromPath:distance,progress:start+length*fraction,
      point:[wrapLongitude(lon+deltaLon*fraction),lat+deltaLat*fraction] });
  }
  return result;
}

export const projections = (lines: readonly Point[][], target: Point, radius: number) =>
  projectSegments(routeSegments(lines),target,radius);
