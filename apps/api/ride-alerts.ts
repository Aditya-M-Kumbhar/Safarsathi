import { createHash,randomUUID } from 'node:crypto';
import type { Actor } from '../../packages/contracts/index.ts';
import type { RidePins } from '../../packages/contracts/managed.ts';
import type { Point,RoadRoute } from '../../packages/contracts/road.ts';
import type { Database,DatabaseQuery } from './db.ts';
import { availableSeats,type Segment } from '../../packages/matching/index.ts';
import { pathLength,metresBetween } from '../../packages/geo/geometry.ts';
import { accessRadius,routeMatch,partialMatch } from './managed-matching.ts';
import { missing } from './drivers.ts';

const batchSize=10;
type AlertRow=Record<string,unknown>&{id:string;actor_id:string;country:string|null;travel_date:string;time_zone:string;
  window_start:Date;window_end:Date;expires_at:Date;pins:RidePins;samples:Point[];seats:number;pickup_label:string;dropoff_label:string};
type AlertSearch={date:string;timeZone:string;country?:string;seats:number;pins:RidePins;alertLabels?:{pickup:string;dropoff:string}};
type AlertBasis={id:string;driver_id:string;departure:Date;arrival:Date;route:RoadRoute;country_code:string|null};
const visibleFields="id,travel_date::text AS date,time_zone AS \"timeZone\",country,seats,pins,pickup_label AS \"pickupLabel\",dropoff_label AS \"dropoffLabel\",expires_at AS \"expiresAt\"";
async function enqueue(tx:DatabaseQuery,type:string,payload:object) {
  await tx.query('INSERT INTO outbox(id,type,payload) VALUES ($1,$2,$3)',[randomUUID(),type,JSON.stringify(payload)]);
}
function searchBounds(pins:RidePins,samples:Point[]) {
  const points=[pins.pickup,pins.dropoff,...samples],lons=points.map(point=>point[0]),lats=points.map(point=>point[1]);
  const padding=accessRadius(pins)/110000;
  const south=Math.max(-90,Math.min(...lats)-padding),north=Math.min(90,Math.max(...lats)+padding);
  const longitudePadding=padding/Math.max(0.0001,Math.cos(Math.max(Math.abs(south),Math.abs(north))*Math.PI/180));
  const west=Math.min(...lons)-longitudePadding,east=Math.max(...lons)+longitudePadding;
  return west< -180||east>180||east-west>180?`((-180,${south}),(180,${north}))`:`((${west},${south}),(${east},${north}))`;
}
export async function saveRideAlert(db:Database,actor:Actor,value:AlertSearch,start:Date,end:Date,samples:Point[]) {
  return db.transaction(async tx=>{
    const clock=(await tx.query<{now:Date}>('SELECT clock_timestamp() AS now')).rows[0].now;
    if(end<=clock||start.getTime()>clock.getTime()+30*86400000)return null;
    const account=await tx.query("SELECT id FROM managed_accounts WHERE id=$1 AND state='active' FOR UPDATE",[actor.id]);
    if(!account.rows.length)throw missing();
    const key=createHash('sha256').update(JSON.stringify([value.date,value.timeZone,value.country??null,value.seats,
      value.pins.pickup.map(n=>n.toFixed(5)),value.pins.dropoff.map(n=>n.toFixed(5))])).digest('hex');
    const existing=(await tx.query(`SELECT ${visibleFields} FROM ride_alerts WHERE actor_id=$1 AND search_key=$2 AND expires_at>clock_timestamp()`,[actor.id,key])).rows[0];
    if(existing)return existing;
    await tx.query('DELETE FROM ride_alerts WHERE actor_id=$1 AND search_key=$2 AND expires_at<=clock_timestamp()',[actor.id,key]);
    const count=(await tx.query<{count:number}>('SELECT count(*)::int AS count FROM ride_alerts WHERE actor_id=$1 AND expires_at>clock_timestamp()',[actor.id])).rows[0].count;
    if(count>=5)return null;
    const id=randomUUID(),expiry=new Date(Math.min(end.getTime(),clock.getTime()+7*86400000));
    const alert=(await tx.query(`INSERT INTO ride_alerts(id,actor_id,search_key,country,travel_date,time_zone,window_start,window_end,expires_at,pins,samples,route_bounds,pickup_label,dropoff_label,seats)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::box,$13,$14,$15) RETURNING ${visibleFields}`,
    [id,actor.id,key,value.country??null,value.date,value.timeZone,start,end,expiry,JSON.stringify(value.pins),JSON.stringify(samples),searchBounds(value.pins,samples),value.alertLabels?.pickup??'Saved pickup',value.alertLabels?.dropoff??'Saved destination',value.seats])).rows[0];
    // Recheck existing candidates after the alert is committed, closing the search/publication race.
    await enqueue(tx,'RideAlertScanSearch',{id});
    return alert;
  });
}
export async function listRideAlerts(db:Database,actor:string,id?:string){
  return (await db.query(`SELECT ${visibleFields} FROM ride_alerts WHERE actor_id=$1 AND expires_at>clock_timestamp()${id?' AND id=$2':''} ORDER BY expires_at,id`,id?[actor,id]:[actor])).rows;
}
export async function cancelRideAlert(db:Database,actor:string,id:string){
  await db.transaction(async tx=>{
    await tx.query('DELETE FROM ride_alerts WHERE actor_id=$1 AND id=$2',[actor,id]);
    await tx.query("UPDATE notifications SET read_at=COALESCE(read_at,clock_timestamp()) WHERE actor_id=$1 AND target_id=$2 AND kind='ManagedRideAlertFound'",[actor,id]);
  });
  return {id};
}
export async function enqueueRideAlertScan(tx:DatabaseQuery,id:string){
  // Both publication and alert creation enqueue a scan, so concurrent commits cannot miss each other.
  await enqueue(tx,'RideAlertScanTrip',{id});
}

type Candidate=AlertRow&{trip_id:string};
type CandidateTrip=Record<string,unknown>&{departure:Date;arrival:Date;route:RoadRoute;trip_seats:number;reserved:Segment[]};
export async function scanRideAlerts(tx:DatabaseQuery,kind:'RideAlertScanTrip'|'RideAlertScanSearch',id:string,cursor:string|null){
  const tripScan=kind==='RideAlertScanTrip';
  const result=await tx.query<Candidate>(`SELECT a.*,t.id AS trip_id
    FROM ride_alerts a JOIN managed_trips t ON t.route_bounds && a.route_bounds AND t.departure<a.window_end AND t.arrival>=a.window_start
    JOIN managed_accounts passenger ON passenger.id=a.actor_id AND passenger.state='active'
    JOIN managed_accounts driver ON driver.id=t.driver_id AND driver.state='active' AND NOT driver.driver_suspended
    JOIN managed_driver_vehicles v ON v.actor_id=t.driver_id AND v.revision=t.verification_revision
    JOIN meeting_points p ON p.id=t.pickup_id JOIN meeting_points d ON d.id=t.dropoff_id
    WHERE ${tripScan?'t.id=$1':'a.id=$1'} AND ($2::uuid IS NULL OR ${tripScan?'a.id':'t.id'}>$2)
    AND a.expires_at>clock_timestamp() AND t.departure>clock_timestamp() AND t.state='published'
    AND (a.country IS NULL OR a.country=t.country_code) AND a.actor_id<>t.driver_id AND a.seats<=t.seats
    AND (v.state='pending' OR (v.state='approved' AND v.valid_until>t.arrival))
    AND (p.source='driver' OR p.approved_until>t.arrival) AND (d.source='driver' OR d.approved_until>t.arrival)
    AND EXISTS(SELECT 1 FROM managed_market_policy WHERE singleton AND open)
    AND (t.community_id IS NULL OR (EXISTS(SELECT 1 FROM memberships m WHERE m.community_id=t.community_id AND m.actor_id=a.actor_id AND m.status='approved')
      AND EXISTS(SELECT 1 FROM memberships m WHERE m.community_id=t.community_id AND m.actor_id=t.driver_id AND m.status='approved')))
    AND NOT EXISTS(SELECT 1 FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.passenger_id=a.actor_id AND b.state IN ('pending','confirmed','completed'))
    AND NOT EXISTS(SELECT 1 FROM ride_alert_matches m WHERE m.alert_id=a.id AND m.trip_id=t.id)
    ORDER BY ${tripScan?'a.id':'t.id'} LIMIT $3`,[id,cursor,batchSize+1]);
  let cachedTrip:CandidateTrip|undefined;
  for(const row of result.rows.slice(0,batchSize)){
    const ride=tripScan&&cachedTrip?cachedTrip:(await tx.query<CandidateTrip>(`SELECT t.departure,t.arrival,t.route,t.seats AS trip_seats,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('pickup',COALESCE(b.segment_start_mm,0),'dropoff',COALESCE(b.segment_end_mm,1000000000000),'seats',b.seats))
      FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.state='confirmed'),'[]'::jsonb) AS reserved
      FROM managed_trips t WHERE t.id=$1 AND t.state='published' AND t.departure>clock_timestamp()`,[row.trip_id])).rows[0];
    if(!ride)continue;
    if(tripScan)cachedTrip=ride;
    const match=routeMatch(ride.route.lines,row.pins)??partialMatch(ride.route.lines,row.pins,row.samples);
    if(!match)continue;
    const total=pathLength(ride.route.lines);
    if(!(total>0))continue;
    const estimated=ride.departure.getTime()+match.range.pickup/1000/total*(ride.arrival.getTime()-ride.departure.getTime());
    if(estimated<row.window_start.getTime()||estimated>=row.window_end.getTime())continue;
    if(availableSeats(ride.trip_seats,ride.reserved,match.range.pickup,match.range.dropoff)<row.seats)continue;
    const active=await tx.query('SELECT id FROM ride_alerts WHERE id=$1 AND expires_at>clock_timestamp() FOR UPDATE',[row.id]);
    if(!active.rows.length)continue;
    const inserted=await tx.query('INSERT INTO ride_alert_matches(alert_id,trip_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING alert_id',[row.id,row.trip_id]);
    if(inserted.rows.length)await enqueue(tx,'ManagedRideAlertFound',{alertId:row.id,tripId:row.trip_id});
  }
  if(result.rows.length>batchSize){const last=result.rows[batchSize-1];await enqueue(tx,kind,{id,cursor:tripScan?last.id:last.trip_id});}
}
export async function expireRideAlerts(db:Database){
  await db.transaction(async tx=>{
    const expired=await tx.query<{id:string;actor_id:string}>(`SELECT id,actor_id FROM ride_alerts WHERE expires_at<=clock_timestamp()
      ORDER BY expires_at,id LIMIT 200 FOR UPDATE SKIP LOCKED`);
    if(!expired.rows.length)return;
    const events=expired.rows.map(alert=>({id:randomUUID(),payload:{alertId:alert.id,actorId:alert.actor_id}}));
    await tx.query(`INSERT INTO outbox(id,type,payload) SELECT id,'ManagedRideAlertExpired',payload
      FROM jsonb_to_recordset($1::jsonb) AS event(id uuid,payload jsonb)`,[JSON.stringify(events)]);
    await tx.query(`UPDATE notifications n SET read_at=COALESCE(n.read_at,clock_timestamp())
      FROM jsonb_to_recordset($1::jsonb) AS a(id uuid,actor_id uuid)
      WHERE n.target_id=a.id AND n.actor_id=a.actor_id AND n.kind='ManagedRideAlertFound'`,[JSON.stringify(expired.rows)]);
    await tx.query('DELETE FROM ride_alerts WHERE id=ANY($1::uuid[])',[expired.rows.map(alert=>alert.id)]);
  });
}
export async function closeRideAlerts(tx:DatabaseQuery,trip:AlertBasis,booking:{passenger_id:string;seats:number;segment_start_mm:number|null;segment_end_mm:number|null;meeting_segment?:unknown}){
  const alerts=await tx.query<AlertRow>(`SELECT * FROM ride_alerts WHERE actor_id=$1 AND ($2::text IS NULL OR country IS NULL OR country=$2)
    AND window_start<=$3 AND window_end>$4 AND seats<=$5 ORDER BY id FOR UPDATE`,[booking.passenger_id,trip.country_code,trip.arrival,trip.departure,booking.seats]);
  const total=pathLength(trip.route.lines);
  if(!(total>0))return;
  const bookedStart=booking.segment_start_mm??0,bookedEnd=booking.segment_end_mm??Math.round(total*1000);
  const requested=(booking.meeting_segment as {requestedPins?:RidePins}|null)?.requestedPins;
  for(const alert of alerts.rows){
    const match=routeMatch(trip.route.lines,alert.pins)??partialMatch(trip.route.lines,alert.pins,alert.samples);
    if(!match)continue;
    const estimated=trip.departure.getTime()+match.range.pickup/1000/total*(trip.arrival.getTime()-trip.departure.getTime());
    if(estimated<alert.window_start.getTime()||estimated>=alert.window_end.getTime())continue;
    const overlap=Math.max(0,Math.min(bookedEnd,match.range.dropoff)-Math.max(bookedStart,match.range.pickup));
    const sameRequest=requested&&metresBetween(requested.pickup,alert.pins.pickup)<=100&&metresBetween(requested.dropoff,alert.pins.dropoff)<=100;
    if(sameRequest||overlap>=0.7*(match.range.dropoff-match.range.pickup)){
      await tx.query('DELETE FROM ride_alerts WHERE id=$1',[alert.id]);
      await tx.query("UPDATE notifications SET read_at=COALESCE(read_at,clock_timestamp()) WHERE actor_id=$1 AND target_id=$2 AND kind='ManagedRideAlertFound'",[booking.passenger_id,alert.id]);
    }
  }
}
