import type { TrafficSnapshot } from '../contracts/managed.ts';
import type { Point } from '../contracts/road.ts';
import { routeSegments, wrapLongitude } from '../geo/geometry.ts';

// Fractions refer to cumulative distance along the original committed route.
export function trafficTravelSeconds(baseSeconds:number,from:number,to:number,traffic?:TrafficSnapshot|null) {
  const start=Math.max(0,Math.min(1,from)),end=Math.max(start,Math.min(1,to));
  let seconds=baseSeconds*(end-start);
  for(const section of traffic?.sections??[]){
    const overlap=Math.max(0,Math.min(section.to,end)-Math.max(section.from,start));
    seconds+=baseSeconds*overlap*(section.multiplier-1);
  }
  return Math.max(0,seconds);
}

export function trafficGeometry(lines:Point[][],traffic:TrafficSnapshot|null|undefined) {
  if(!traffic?.sections.length)return [];
  const segments=routeSegments(lines),total=segments.at(-1)?segments.at(-1)!.start+segments.at(-1)!.length:0;
  if(!total)return [];
  let index=0;
  return traffic.sections.flatMap(section=>{
    const start=section.from*total,end=section.to*total;
    const result:{state:typeof section.state;points:Point[]}[]=[];
    while(index<segments.length&&segments[index].start+segments[index].length<=start)index++;
    while(index<segments.length&&segments[index].start<end){
      const segment=segments[index],from=Math.max(0,(start-segment.start)/segment.length),to=Math.min(1,(end-segment.start)/segment.length);
      const point=(fraction:number):Point=>[wrapLongitude(segment.from[0]+segment.deltaLon*fraction),segment.from[1]+segment.deltaLat*fraction];
      if(to>from)result.push({state:section.state,points:[point(from),point(to)]});
      if(segment.start+segment.length>end)break;
      index++;
    }
    return result;
  });
}
