import type { RideMatch, RidePins } from '../../packages/contracts/managed.ts';
import type { Point } from '../../packages/contracts/road.ts';
import { metresBetween, projectSegments, routeSegments } from '../../packages/geo/geometry.ts';
import { sharedRoadSection } from '../../packages/matching/corridor.ts';
import type { Segment } from '../../packages/matching/index.ts';
export type SeatRange = Pick<Segment,'pickup'|'dropoff'>;
export type SegmentMatch = {match:RideMatch;range:SeatRange};
const fullRide={pickup:0,dropoff:1000000000000};

export function accessRadius(pins: RidePins) {
  return Math.min(5000, Math.max(900, metresBetween(pins.pickup,pins.dropoff)*0.025));
}

export function nearbyBox([lon,lat]: Point, radius: number) {
  const latDelta = radius / 110000;
  const lonDelta = radius / (110000 * Math.cos(Math.min(90, Math.abs(lat)+latDelta)*Math.PI/180));
  const crossesDateLine = lon-lonDelta < -180 || lon+lonDelta > 180;
  return `((${crossesDateLine ? -180 : lon-lonDelta},${Math.max(-90,lat-latDelta)}),
    (${crossesDateLine ? 180 : lon+lonDelta},${Math.min(90,lat+latDelta)}))`;
}

export function routeMatch(lines: Point[][], pins: RidePins): SegmentMatch | null {
  const radius = accessRadius(pins);
  const segments = routeSegments(lines);
  const pickups = projectSegments(segments,pins.pickup,radius);
  const dropoffs = projectSegments(segments,pins.dropoff,radius);
  const minimumShared = Math.max(100, metresBetween(pins.pickup,pins.dropoff)*0.7);
  let index = 0;
  let nearest: (typeof pickups)[number] | undefined;
  let best: SegmentMatch | null = null;
  for (const dropoff of dropoffs) {
    while (index < pickups.length && pickups[index].progress <= dropoff.progress - minimumShared) {
      const pickup = pickups[index++];
      if (!nearest || pickup.metresFromPath <= nearest.metresFromPath) nearest = pickup;
    }
    if (!nearest) continue;
    const range = { pickup:Math.round(nearest.progress*1000),dropoff:Math.round(dropoff.progress*1000) };
    if (range.dropoff >= fullRide.dropoff) break;
    const candidate = { pickup:nearest.point,dropoff:dropoff.point,pickupDistance:Math.round(nearest.metresFromPath),
      dropoffDistance:Math.round(dropoff.metresFromPath),sharedMetres:Math.round(dropoff.progress-nearest.progress) };
    if (!best || candidate.pickupDistance+candidate.dropoffDistance < best.match.pickupDistance+best.match.dropoffDistance)
      best = { match:candidate,range };
  }
  return best;
}

export function partialMatch(lines: Point[][], pins: RidePins, samples: Point[]): SegmentMatch | null {
  const section = sharedRoadSection(lines,coverageSamples(lines,samples));
  if (!section || section.dropoff.progress-section.pickup.progress<100) return null;
  const { pickup,dropoff,percentage } = section;
  const booked = routeMatch(lines,{ pickup:pickup.point,dropoff:dropoff.point });
  if (!booked || Math.abs(booked.range.pickup/1000-pickup.progress)>100 ||
      Math.abs(booked.range.dropoff/1000-dropoff.progress)>100) return null;
  return { range:booked.range,match:{ pickup:pickup.point,dropoff:dropoff.point,pickupDistance:Math.round(metresBetween(pins.pickup,pickup.point)),
    dropoffDistance:Math.round(metresBetween(pins.dropoff,dropoff.point)),sharedMetres:Math.round(dropoff.progress-pickup.progress),
    coveragePercent:percentage } };
}

function coverageSamples(lines:Point[][],samples:Point[]){
  // Keep large intercity routes within a bounded projection budget.
  return samples.length===51&&lines.reduce((count,line)=>count+line.length,0)>10000?samples.filter((_,index)=>index%2===0):samples;
}

export function matchRideRoute(lines:Point[][],pins:RidePins,samples:Point[]):SegmentMatch|null {
  const direct=routeMatch(lines,pins);
  if(!direct)return partialMatch(lines,pins,samples);
  if(samples.length>1){
    const shared=sharedRoadSection(lines,coverageSamples(lines,samples),0,{start:direct.range.pickup/1000,end:direct.range.dropoff/1000});
    direct.match.matchPercent=Math.round(shared?.percentage??0);
  }
  return direct;
}
