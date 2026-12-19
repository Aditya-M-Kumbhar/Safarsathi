import type { RideMatch, RidePins, WalkingLeg } from '../contracts/managed.ts';
import type { Point, RoutingPort } from '../contracts/road.ts';
import { metresBetween, routeSegments, wrapLongitude } from '../geo/geometry.ts';
import { availableSeats, type Segment } from './index.ts';

type Range = Pick<Segment,'pickup'|'dropoff'>;
type Candidate = { point:Point; progress:number; walk?:WalkingLeg };
type Plan = { match:RideMatch; range:Range };

// Limit the number of paid pedestrian-route lookups per booking while exploring both sides of the nearest point.
export async function optimizeWalkingMeetings(lines:Point[][],requested:RidePins,baseline:Plan,offered:number,needed:number,
  reserved:Segment[],routing:RoutingPort):Promise<Plan> {
  const segments=routeSegments(lines);
  const total=segments.length ? segments.at(-1)!.start+segments.at(-1)!.length : 0;
  const at=(progress:number):Point=>{
    const segment=segments.find(item=>item.start+item.length>=progress) ?? segments.at(-1)!;
    const fraction=Math.max(0,Math.min(1,(progress-segment.start)/segment.length));
    return [wrapLongitude(segment.from[0]+segment.deltaLon*fraction),segment.from[1]+segment.deltaLat*fraction];
  };
  const candidates=(endpoint:'pickup'|'dropoff'):Candidate[]=>{
    const progress=baseline.range[endpoint]/1000;
    const original=requested[endpoint], point=baseline.match[endpoint];
    const distance=metresBetween(original,point);
    const step=Math.min(350,Math.max(120,distance/2));
    const direction=endpoint==='pickup' ? -1 : 1;
    const offsets=baseline.match.coveragePercent ? [direction*step,direction*step*2] : [-step,step];
    const choices:Candidate[]=[{point,progress}];
    for (const offset of offsets) {
      const next=Math.max(0,Math.min(total,progress+offset));
      if (Math.abs(next-progress)>=25 && !choices.some(choice=>Math.abs(choice.progress-next)<25)) choices.push({point:at(next),progress:next});
    }
    return choices;
  };
  async function measure(choices:Candidate[],endpoint:'pickup'|'dropoff') {
    for (const choice of choices) {
      const original=requested[endpoint];
      const direct=metresBetween(original,choice.point);
      if (direct===0) { choice.walk={metres:0,seconds:0}; continue; }
      // Very remote alternatives remain available as geometric matches, without an inaccurate pedestrian estimate.
      if (direct>10000) continue;
      const points=endpoint==='pickup' ? [original,choice.point] : [choice.point,original];
      const route=await routing.route(points,'walk');
      if (route && route.metres>=Math.max(0,direct-90)) choice.walk={metres:route.metres,seconds:route.seconds};
    }
    return choices;
  }
  if (!total) return baseline;
  const [pickups,dropoffs]=await Promise.all([measure(candidates('pickup'),'pickup'),measure(candidates('dropoff'),'dropoff')]);
  const match=(pickup:Candidate,dropoff:Candidate):Plan=>({
    range:{pickup:Math.round(pickup.progress*1000),dropoff:Math.round(dropoff.progress*1000)},
    match:{...baseline.match,pickup:pickup.point,dropoff:dropoff.point,requestedPins:requested,
      pickupDistance:Math.round(metresBetween(requested.pickup,pickup.point)),
      dropoffDistance:Math.round(metresBetween(requested.dropoff,dropoff.point)),
      sharedMetres:Math.round(dropoff.progress-pickup.progress),pickupWalk:pickup.walk,dropoffWalk:dropoff.walk},
  });
  const minimumShared=Math.max(100,baseline.match.coveragePercent ? (baseline.range.dropoff-baseline.range.pickup)/1000-0.1 :
    metresBetween(requested.pickup,requested.dropoff)*0.7);
  const eligible=pickups.flatMap(pickup=>dropoffs.flatMap(dropoff=>{
    if (!pickup.walk || !dropoff.walk || dropoff.progress-pickup.progress<minimumShared) return [];
    const plan=match(pickup,dropoff);
    return availableSeats(offered,reserved,plan.range.pickup,plan.range.dropoff)>=needed ? [plan] : [];
  }));
  eligible.sort((a,b)=>(a.match.pickupWalk!.metres+a.match.dropoffWalk!.metres)-(b.match.pickupWalk!.metres+b.match.dropoffWalk!.metres) ||
    b.match.sharedMetres-a.match.sharedMetres);
  return eligible[0] ?? match(pickups[0],dropoffs[0]);
}
