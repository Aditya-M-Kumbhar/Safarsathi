import { createHmac, createHash } from 'node:crypto';
import { z } from 'zod';
import type { Point, RoadRoute } from '../../packages/contracts/road.ts';
import type { TrafficSection, TrafficSnapshot } from '../../packages/contracts/managed.ts';
import { metresBetween, pathLength, projectSegments, routeSegments, wrapLongitude } from '../../packages/geo/geometry.ts';
import type { Database } from './db.ts';

export type Probe = { point:Point; accuracy:number; capturedAt:Date };
type RoadSpan = { key:string; start:number; end:number; normal:number };
const traceSchema=z.object({edges:z.array(z.object({id:z.number().int().nonnegative(),length:z.number().positive(),speed:z.number().positive()})).min(1),
  matched_points:z.array(z.object({type:z.string(),edge_index:z.number().int().optional(),distance_along_edge:z.number().min(0).max(1).optional(),
    distance_from_trace_point:z.number().nonnegative().optional(),begin_route_discontinuity:z.boolean().optional(),end_route_discontinuity:z.boolean().optional()})).optional(),
  confidence_score:z.number().optional()});
type Trace=z.infer<typeof traceSchema>;

// The fallback deliberately identifies identical directed geometry, not nearby roads.
export function corridorSpans(route:RoadRoute):RoadSpan[] {
  const segments=routeSegments(route.lines),normal=route.seconds>0?route.metres/route.seconds*3.6:0;
  if(!normal)return [];
  return segments.map(segment=>{
    const end:Point=[wrapLongitude(segment.from[0]+segment.deltaLon),segment.from[1]+segment.deltaLat];
    const key='corridor:'+ [...segment.from,...end].map(value=>value.toFixed(5)).join(',');
    return {key,start:segment.start,end:segment.start+segment.length,normal};
  });
}

function closest(segments:ReturnType<typeof routeSegments>,probe:Probe) {
  const hits=projectSegments(segments,probe.point,Math.min(30,probe.accuracy+8)).sort((a,b)=>a.metresFromPath-b.metresFromPath);
  const first=hits[0];
  return first&&!hits.slice(1).some(hit=>Math.abs(hit.progress-first.progress)>80&&hit.metresFromPath-first.metresFromPath<10)?first:undefined;
}

export function probeRange(route:RoadRoute,previous:Probe,current:Probe,stopProgress:number[]) {
  const elapsed=(current.capturedAt.getTime()-previous.capturedAt.getTime())/1000;
  if(elapsed<4||elapsed>40||previous.accuracy>30||current.accuracy>30)return null;
  const displacement=metresBetween(previous.point,current.point);
  if(displacement<Math.max(8,(previous.accuracy+current.accuracy)/2)||displacement/elapsed*3.6>160)return null;
  const segments=routeSegments(route.lines),start=closest(segments,previous),end=closest(segments,current);
  if(!start||!end||end.progress<=start.progress)return null;
  const travelled=end.progress-start.progress;
  if(travelled>displacement*1.8+30||travelled/elapsed*3.6>160)return null;
  if([0,pathLength(route.lines),...stopProgress].some(stop=>stop>=start.progress-60&&stop<=end.progress+60))return null;
  const speed=travelled/elapsed*3.6;
  if(speed<2)return null;
  return {start:start.progress,end:end.progress,speed,elapsed};
}

export function traceSpans(trace:Trace,graph:string):RoadSpan[] {
  const first=trace.matched_points?.[0],last=trace.matched_points?.at(-1);
  if(!first||!last||first.type!=='matched'||last.type!=='matched'||first.edge_index===undefined||last.edge_index===undefined||
    first.distance_along_edge===undefined||last.distance_along_edge===undefined||first.edge_index>last.edge_index||
    (trace.confidence_score??1)<.7||trace.matched_points?.some(p=>p.type==='unmatched'||p.begin_route_discontinuity||p.end_route_discontinuity||(p.distance_from_trace_point??0)>35))return [];
  let distance=0;
  return trace.edges.slice(first.edge_index,last.edge_index+1).flatMap((edge,i,edges)=>{
    const fraction=(i===edges.length-1?last.distance_along_edge!:1)-(i===0?first.distance_along_edge!:0);
    if(fraction<=0)return [];
    const metres=edge.length*1000*fraction,start=distance;distance+=metres;
    return [{key:'valhalla:'+graph+':'+edge.id,start,end:distance,normal:edge.speed}];
  });
}

export class TrafficIntelligence {
  private running=0;
  private estimating=0;
  private readonly cache=new Map<string,{until:number;value:TrafficSnapshot|null;pending:boolean}>();
  private readonly graphCache=new Map<string,{until:number;result:Promise<RoadSpan[]>}>();
  constructor(private readonly db:Database,private readonly secret:string,
    private readonly valhalla?:{url:string;graph:string},private readonly fetcher:typeof fetch=fetch){}

  private async trace(points:Point[]) {
    if(!this.valhalla||points.length<2||points.length>1800)return [];
    const response=await this.fetcher(new URL('trace_attributes',this.valhalla.url),{
      method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(3000),
      body:JSON.stringify({shape:points.map(([lon,lat])=>({lon,lat})),shape_match:'map_snap',costing:'auto',
        filters:{action:'include',attributes:['edge.id','edge.length','edge.speed','matched.type','matched.edge_index','matched.distance_along_edge','matched.distance_from_trace_point','matched.begin_route_discontinuity','matched.end_route_discontinuity']}}),
    });
    if(!response.ok)return [];
    const parsed=traceSchema.safeParse(await response.json());
    return parsed.success?traceSpans(parsed.data,this.valhalla.graph):[];
  }

  // An overload drops a traffic probe. Ride tracking continues independently.
  record(actor:string,route:RoadRoute,previous:Probe,current:Probe,stops:number[]) {
    if(this.running>=8)return;
    const span=probeRange(route,previous,current,stops);
    if(!span)return;
    this.running++;
    void this.store(actor,route,previous,current,span).catch(()=>{}).finally(()=>{this.running--;});
  }

  private async store(actor:string,route:RoadRoute,previous:Probe,current:Probe,span:NonNullable<ReturnType<typeof probeRange>>) {
    let roads=corridorSpans(route).filter(road=>Math.min(road.end,span.end)-Math.max(road.start,span.start)>=Math.min(8,(road.end-road.start)*.35));
    let speed=span.speed;
    if(this.valhalla){
      try {
        const matched=await this.trace([previous.point,current.point]);
        const metres=matched.at(-1)?.end??0;
        if(metres>0&&Math.abs(metres-(span.end-span.start))<Math.max(25,metres*.35)){
          const matchedSpeed=metres/span.elapsed*3.6;
          if(matchedSpeed>=2&&matchedSpeed<=160){roads=matched;speed=matchedSpeed;}
        }
      } catch { /* Keep conservative corridor estimates when the graph is unavailable. */ }
    }
    if(!roads.length)return;
    // Rotate the pseudonymous probe ID daily; never store a driver ID or GPS pair.
    const probe=createHmac('sha256',this.secret).update('traffic:'+current.capturedAt.toISOString().slice(0,10)+':'+actor).digest('hex');
    await this.db.query(`INSERT INTO traffic_observations(road_key,probe_key,speed_kph,observed_at)
      SELECT unnest($1::text[]),$2,$3,$4 ON CONFLICT(road_key,probe_key) DO UPDATE
      SET speed_kph=EXCLUDED.speed_kph,observed_at=EXCLUDED.observed_at WHERE traffic_observations.observed_at<EXCLUDED.observed_at`,
    [[...new Set(roads.map(road=>road.key))],probe,speed,current.capturedAt]);
  }

  snapshot(id:string,route:RoadRoute) {
    const key=id+':'+createHash('sha256').update(JSON.stringify(route.lines)).digest('hex').slice(0,16),now=Date.now();
    const existing=this.cache.get(key);
    if(existing&&(existing.pending||existing.until>now))return existing.value;
    if(this.estimating>=8)return existing?.value??null;
    const entry={until:now+30000,value:existing?.value??null,pending:true};
    if(this.cache.size>=256)this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key,entry);
    this.estimating++;
    void this.estimate(key,route).then(value=>{entry.value=value;}).catch(()=>{entry.value=null;}).finally(()=>{entry.pending=false;this.estimating--;});
    return entry.value;
  }

  private async estimate(key:string,route:RoadRoute):Promise<TrafficSnapshot|null> {
    let roads=corridorSpans(route),source:TrafficSnapshot['source']='route-corridor';
    if(this.valhalla){
      const now=Date.now();let cached=this.graphCache.get(key);
      if(!cached||cached.until<=now){
        const result=this.trace(route.lines.flat()).catch(()=>[]);
        if(this.graphCache.size>=128)this.graphCache.delete(this.graphCache.keys().next().value!);
        this.graphCache.set(key,cached={until:now+600000,result});
      }
      const matched=await cached.result,metres=matched.at(-1)?.end??0;
      if(metres>0&&Math.abs(metres-pathLength(route.lines))<Math.max(100,metres*.15)){roads=matched;source='valhalla';}
    }
    const total=roads.at(-1)?.end??0;if(!total||roads.length>20000)return null;
    const rows=(await this.db.query<{road_key:string;speed:number;observed:Date}>(`SELECT road_key,percentile_cont(0.5) WITHIN GROUP(ORDER BY speed_kph) AS speed,MAX(observed_at) AS observed
      FROM traffic_observations WHERE road_key=ANY($1::text[]) AND observed_at>clock_timestamp()-interval '15 minutes'
      AND observed_at >= date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      GROUP BY road_key HAVING COUNT(*)>=3`,[[...new Set(roads.map(road=>road.key))]])).rows;
    const byKey=new Map(rows.map(row=>[row.road_key,row]));
    const sections:TrafficSection[]=[];
    for(const road of roads){
      const row=byKey.get(road.key);if(!row)continue;
      const multiplier=Math.max(1,Math.min(4,road.normal/row.speed));
      sections.push({from:road.start/total,to:road.end/total,multiplier,speedKph:Math.round(row.speed),state:multiplier>=2?'heavy':multiplier>=1.3?'slow':'clear'});
    }
    if(!sections.length)return null;
    const visible=sections.slice(0,1000);
    return {source,observedAt:new Date(Math.max(...rows.map(row=>row.observed.getTime()))).toISOString(),
      coverage:visible.reduce((sum,section)=>sum+section.to-section.from,0),sections:visible};
  }
}
