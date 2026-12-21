import type { Point } from '../contracts/road.ts';
import { metresBetween, pathLength, projectSegments, routeSegments, wrapLongitude } from '../geo/geometry.ts';

const defaultIntervals = 20;
export const corridorRadius = 1000;

export function corridorAnchors(samples: Point[]) {
  const intervals=samples.length-1;
  if (intervals<defaultIntervals) return [];
  const minimumIntervals=Math.ceil(intervals*0.7);
  return [samples[intervals-minimumIntervals],samples[minimumIntervals]];
}

export function sampleRoad(lines: Point[][],intervals=defaultIntervals): Point[] {
  const step = pathLength(lines)/intervals;
  if (!(step > 0)) return [];
  const samples: Point[] = [lines[0][0]];
  let progress = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length && samples.length < intervals; i++) {
      const [lon,lat] = line[i-1], [nextLon,nextLat] = line[i];
      const length = metresBetween(line[i-1],line[i]);
      while (length > 0 && samples.length < intervals && samples.length*step <= progress+length) {
        const t = (samples.length*step-progress)/length;
        samples.push([wrapLongitude(lon+wrapLongitude(nextLon-lon)*t),lat+(nextLat-lat)*t]);
      }
      progress += length;
    }
  }
  return [...samples,lines.at(-1)!.at(-1)!];
}

export function sharedRoadSection(lines: Point[][], samples: Point[], minimumFraction=0.7, range?:{start:number;end:number}) {
  const intervals=samples.length-1;
  if (intervals<defaultIntervals) return null;
  const minimumIntervals=Math.max(1,Math.ceil(intervals*minimumFraction));
  type Hit = ReturnType<typeof projectSegments>[number];
  const segments = routeSegments(lines);
  const hits = new Map<number,Hit[]>();
  const at = (index: number) => {
    const cached = hits.get(index);
    if (cached) return cached;
    const result = projectSegments(segments,samples[index],corridorRadius).filter(hit=>!range||hit.progress>=range.start-1&&hit.progress<=range.end+1);
    hits.set(index,result);
    return result;
  };
  if (minimumFraction>0.5 && !at(Math.floor(intervals/2)).length) return null;
  let best: { pickup:Hit; dropoff:Hit; percentage:number } | null = null;
  for (let first = 0; first <= intervals-minimumIntervals; first++) {
    if (best && (intervals-first)*100/intervals<=best.percentage) break;
    for (const pickup of at(first)) {
      let previous = pickup;
      for (let next = first+1; next <= intervals; next++) {
        const span = metresBetween(samples[next-1],samples[next]);
        const possible = at(next).find(hit => hit.progress > previous.progress &&
          hit.progress-previous.progress <= Math.max(span*2,span+corridorRadius*2));
        if (!possible) break;
        previous = possible;
        if (next-first >= minimumIntervals) {
          const percentage = (next-first)*100/intervals;
          if (!best || percentage > best.percentage) best = { pickup,dropoff:possible,percentage };
        }
      }
    }
  }
  return best;
}
