import {randomUUID} from 'node:crypto';
import type {Point,RoadRoute,RoutingPort} from '../../packages/contracts/road.ts';
import type {RidePins} from '../../packages/contracts/managed.ts';
import type {Database,DatabaseQuery} from './db.ts';
import {metresBetween,pathLength,projections} from '../../packages/geo/geometry.ts';
import {corridorSpans} from './traffic.ts';
import {collapseRouteLegs} from './routing.ts';
import {matchRideRoute} from './managed-matching.ts';

const shiv:Point=[73.8535,18.5307],ramtekdi:Point=[73.919,18.503],saswad:Point=[74.032,18.345],jejuri:Point=[74.161,18.276];
export function viaPoints(a:Point,b:Point):Point[]{
  const north=(p:Point)=>metresBetween(p,[73.80,18.68])<17000;
  const south=(p:Point)=>metresBetween(p,[74.58,18.15])<18000;
  if(north(a)&&south(b))return [a,shiv,ramtekdi,saswad,jejuri,b];
  if(north(b)&&south(a))return [a,jejuri,saswad,ramtekdi,shiv,b];
  return [];
}
// Approximate local hour from segment longitude outside the India region.
const localTime=(stamp:string)=>"(("+stamp+" AT TIME ZONE 'UTC') + interval '1 minute' * "+
  "CASE WHEN split_part(substr(road_key,10),',',1)::float8 BETWEEN 68 AND 98 "+
  "AND split_part(road_key,',',2)::float8 BETWEEN 6 AND 38 THEN 330 "+
  "ELSE round(split_part(substr(road_key,10),',',1)::float8/15)*60 END)";
export async function aggregateTraffic(db:Database){
  await db.query(`INSERT INTO corridor_history(day,hour,road_key,speed)
    SELECT (${localTime('observed_at')})::date,extract(hour from ${localTime('observed_at')}),road_key,
      percentile_cont(.5) WITHIN GROUP (ORDER BY speed_kph)
    FROM traffic_observations WHERE road_key LIKE 'corridor:%' AND observed_at>now()-interval '15 minutes'
    GROUP BY 1,2,3 HAVING count(distinct probe_key)>=3 ON CONFLICT DO NOTHING`);
  await db.query("DELETE FROM corridor_history WHERE day<current_date-56");
}
async function adjust(db:Database,routes:RoadRoute[],when:Date){
  const spans=routes.map(corridorSpans);
  const rows=await db.query<{road_key:string;speed:number}>(`SELECT road_key,percentile_cont(.5) WITHIN GROUP (ORDER BY speed) AS speed
    FROM corridor_history WHERE road_key=ANY($1::text[]) AND hour=extract(hour from ${localTime('$2::timestamptz')})
    AND (extract(isodow from day)>5)=(extract(isodow from ${localTime('$2::timestamptz')})>5)
    GROUP BY road_key HAVING count(*)>=3`,[spans.flat().map(s=>s.key),when]);
  const speeds=new Map(rows.rows.map(r=>[r.road_key,r.speed]));
  return routes.map((route,i)=>{
    const extra=spans[i].reduce((sum,s)=>sum+(s.end-s.start)*Math.max(0,Math.min(1,s.normal/(speeds.get(s.key)??s.normal)-1)),0);
    const seconds=Math.round(route.seconds*(1+Math.min(.3,extra/Math.max(1,route.metres))));
    return seconds===route.seconds?route:{...route,seconds,legs:[{metres:route.metres,seconds}]};
  });
}
export async function plan(db:Database,port:RoutingPort,a:Point,b:Point,when:Date){
  const via=viaPoints(a,b);
  const [direct,corridor]=await Promise.all([
    port.route([a,b],'drive'),
    via.length?port.route(via,'drive').catch(()=>null):null
  ]);
  if(!direct)return {route:corridor?collapseRouteLegs(corridor):null};
  const candidate=corridor??port.alternative?.(direct);
  if(!candidate||!candidate.metres||!candidate.seconds){
    const [route]=await adjust(db,[direct],when).catch(()=>[direct]);
    return {route};
  }
  const choices=[direct,collapseRouteLegs(candidate)];
  const [base,city]=await adjust(db,choices,when).catch(()=>choices);
  const prefer=corridor?city.seconds<=base.seconds*1.05&&city.metres<=base.metres*1.03:
    city.seconds+city.metres*.012+30<base.seconds+base.metres*.012;
  const route=prefer?city:base,other=prefer?base:city;
  const same=Math.floor((+when+route.seconds*1000)/60000)===Math.floor((+when+other.seconds*1000)/60000);
  if(!same||other.metres>route.metres*1.05)return {route};
  const label=projections(other.lines,shiv,1100).length?'Via Shivajinagar':projections(other.lines,[73.847,18.56],1600).length?'Via Khadki':'Alternative route';
  return {route,other,label};
}
type Option={trip_id:string;driver_id:string;route:RoadRoute;alternative:RoadRoute;departure:Date;seats:number;country_code:string|null;community_id:string|null;notified:boolean};
export async function demand(tx:DatabaseQuery,t:Option){
  const searches=await tx.query<{actor_id:string;pins:RidePins;samples:Point[];window_start:Date;window_end:Date}>(`SELECT a.actor_id,a.pins,a.samples,a.window_start,a.window_end FROM ride_alerts a
    JOIN managed_accounts p ON p.id=a.actor_id AND p.state='active'
    WHERE a.actor_id<>$1 AND a.seats<=$2 AND a.expires_at>now() AND a.window_start<=$3 AND a.window_end>$4
    AND (a.country IS NULL OR a.country=$5)
    AND ($6::uuid IS NULL OR EXISTS(SELECT 1 FROM memberships m WHERE m.community_id=$6 AND m.actor_id=a.actor_id AND m.status='approved'))
    ORDER BY a.id LIMIT 201`,[t.driver_id,t.seats,new Date(+t.departure+Math.max(t.route.seconds,t.alternative.seconds)*1000),t.departure,t.country_code,t.community_id]);
  if(searches.rows.length>200)return 0;
  function riders(route:RoadRoute){
    const ids=new Set<string>(),length=pathLength(route.lines);
    for(const a of searches.rows){
      const match=matchRideRoute(route.lines,a.pins,a.samples);
      if(!match||!length)continue;
      const time=+t.departure+match.range.pickup/length*route.seconds;
      if(time>=+a.window_start&&time<+a.window_end)ids.add(a.actor_id);
    }
    return ids.size;
  }
  return riders(t.alternative)-riders(t.route);
}
export async function refreshAdvice(db:Database){
  await db.query("DELETE FROM route_advice a USING managed_trips t WHERE t.id=a.trip_id AND (t.state<>'published' OR t.departure<=now())");
  await db.transaction(async tx=>{
    const trips=await tx.query<Option>(`SELECT a.*,t.driver_id,t.route,t.departure,t.seats,t.country_code,t.community_id
      FROM route_advice a JOIN managed_trips t ON t.id=a.trip_id
      WHERE t.state='published' AND t.departure>now() AND EXISTS(SELECT FROM managed_market_policy WHERE singleton AND open) AND (t.community_id IS NULL OR EXISTS(SELECT FROM memberships m WHERE m.actor_id=t.driver_id AND m.community_id=t.community_id AND m.status='approved')) AND a.checked_at<now()-interval '50 seconds'
      AND NOT EXISTS(SELECT FROM managed_trip_bookings WHERE trip_id=t.id)
      ORDER BY a.checked_at LIMIT 5 FOR UPDATE OF a SKIP LOCKED`);
    for(const t of trips.rows){
      const gain=await demand(tx,t);
      await tx.query('UPDATE route_advice SET checked_at=now(),gain=$2,notified=notified OR $2>0 WHERE trip_id=$1',[t.trip_id,gain]);
      if(gain>0&&!t.notified)await tx.query("INSERT INTO outbox(id,type,payload) VALUES($1,'ManagedRouteOpportunity',$2)",[randomUUID(),JSON.stringify({tripId:t.trip_id})]);
    }
  });
}
