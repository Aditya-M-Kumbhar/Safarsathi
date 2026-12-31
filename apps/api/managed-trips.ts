import {plan,demand} from './route-advice.ts';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import { minorAmount, ridePhoneInput, ridePins, tripInput, tripLocation, tripSearch,
  type ManagedBooking, type MeetingPlan, type RidePins } from '../../packages/contracts/managed.ts';
import { maxRoadMetres, maxRoadSeconds, type Point, type RoadRoute, type RoutingPort } from '../../packages/contracts/road.ts';
import { metresBetween, pathLength, projections } from '../../packages/geo/geometry.ts';
import { availableSeats, type Segment } from '../../packages/matching/index.ts';
import { corridorAnchors, corridorRadius, sampleRoad } from '../../packages/matching/corridor.ts';
import { optimizeWalkingMeetings } from '../../packages/matching/walking-meetings.ts';
import { buildDriverItinerary } from '../../packages/matching/itinerary.ts';
import { contributionForSegment } from '../../packages/pricing/contributions.ts';
import { countryCurrency, countryMap, isCountryCode, withinCountryExtent } from '../../packages/geo/countries.ts';
import type { Database, DatabaseQuery } from './db.ts';
import type { Market } from './market.ts';
import { DomainError } from './market.ts';
import { blocked, cancelManagedTrip, databaseTime, forbidden, managedEvent, missing } from './drivers.ts';
import type { TrafficIntelligence, Probe } from './traffic.ts';
import { accessRadius, nearbyBox, routeMatch, partialMatch, matchRideRoute, type SeatRange, type SegmentMatch } from './managed-matching.ts';
import { closeRideAlerts, enqueueRideAlertScan, saveRideAlert } from './ride-alerts.ts';

type Row = Record<string, unknown>;
type Trip = Row & { id: string; driver_id: string; verification_revision: number; pickup_id: string; dropoff_id: string;
  departure: Date; arrival: Date; state: string; seats: number; community_id: string | null; route: RoadRoute; sharing_epoch: string | null;
  fare_minor:number; currency:string; country_code:string|null; progress_mm:number|string };
type Booking = Row & { id: string; trip_id: string; passenger_id: string; state: string; seats: number; pickup_attempts: number;
  picked_up_at: Date | null; segment_start_mm: number | null; segment_end_mm: number | null;
  fare_minor:number; fare_ceiling_minor:number; fare_revision:number; fare_proposer:'driver'|'passenger'; request_group:string|null };
type Vehicle = Row & { state: string; revision: number; seat_limit: number; valid_until: Date | null; registration_region:string };
type Endpoint = z.infer<typeof tripInput>['pickup'];

const visible = `(t.community_id IS NULL OR EXISTS (SELECT 1 FROM memberships m
  WHERE m.community_id=t.community_id AND m.actor_id=$1 AND m.status='approved'))`;
const labels = `FROM managed_trips t JOIN meeting_points p ON p.id=t.pickup_id JOIN meeting_points d ON d.id=t.dropoff_id`;
const listColumns = 't.id,t.driver_id,t.departure,t.arrival,t.state,t.seats,t.currency,t.fare_minor,p.label AS pickup,d.label AS dropoff';
type SignedMeetingPlan = SegmentMatch & {actorId:string;tripId:string;expires:number};
const fullRide: SeatRange = { pickup:0,dropoff:1000000000000 };
const tripCapacity = `CROSS JOIN LATERAL (SELECT t.seats-COALESCE(max(used)::int,0) AS available FROM (
  SELECT sum(sum(delta)) OVER (ORDER BY distance) AS used FROM managed_trip_bookings b
  CROSS JOIN LATERAL (VALUES (COALESCE(b.segment_start_mm,${fullRide.pickup}), b.seats),
    (COALESCE(b.segment_end_mm,${fullRide.dropoff}),-b.seats)) events(distance,delta)
  WHERE b.trip_id=t.id AND b.state='confirmed' GROUP BY distance) loads) capacity`;
const reservedSegments = `SELECT COALESCE(b.segment_start_mm,${fullRide.pickup}) AS pickup,
  COALESCE(b.segment_end_mm,${fullRide.dropoff}) AS dropoff,b.seats FROM managed_trip_bookings b`;
const usableVehicle = `(v.state='pending' OR (v.state='approved' AND v.valid_until>t.arrival))`;
const driverRatingColumns=`COALESCE(dr.rating_count,0)::int AS driver_rating_count,CASE WHEN dr.rating_count>0 THEN round(dr.rating_sum::numeric/dr.rating_count,1)::float8 END AS driver_rating`;
const paidMember=(actor:string)=>`(EXISTS(SELECT 1 FROM billing_subscriptions bs JOIN billing_payments bp ON bp.provider_id=bs.provider_id
  WHERE bs.account_id=${actor} AND NOT bp.refunded AND bp.period_start<=clock_timestamp() AND bp.period_end>clock_timestamp())
  OR EXISTS(SELECT 1 FROM billing_upi_orders u WHERE u.account_id=${actor} AND u.payment_id IS NOT NULL
    AND NOT u.refunded AND u.period_start<=clock_timestamp() AND u.period_end>clock_timestamp()))`;
const driverBadges=`${paidMember('t.driver_id')} AS driver_member,(v.state='approved' AND v.valid_until>clock_timestamp() AND NOT owner.driver_suspended) AS driver_verified`;
const usableEndpoints = `(p.source='driver' OR p.approved_until>t.arrival) AND (d.source='driver' OR d.approved_until>t.arrival)`;
const tripId = z.object({ id: z.uuid() }).strict();
const minute = 60000;
const pageSize = 30;
const routeCandidates = 60;
const alternativeDays = 7;

// A pickup must still be ahead of both the last observed route progress and the
// time-based estimate. This works even when the driver isn't sharing GPS.
function pickupAhead(ride:{departure:Date;arrival:Date;state:string;progress_mm:number|string},pickupMm:number,total:number,now:Date) {
  if(ride.state==='published')return ride.departure>now;
  if(ride.state!=='active'||ride.arrival<=now||!Number.isFinite(total)||total<=0)return false;
  const elapsed=Math.max(0,(now.getTime()-ride.departure.getTime())/(ride.arrival.getTime()-ride.departure.getTime()));
  return pickupMm>Math.max(Number(ride.progress_mm),elapsed*total*1000);
}

export class ManagedTrips {
  private readonly searchRoutes = new Map<string,{ expires:number; samples:Promise<Point[]> }>();
  private readonly walkingRoutes = new Map<string,{ expires:number; route:Promise<RoadRoute|null> }>();
  private readonly landmarkLabels=new Map<string,{expires:number;label:Promise<string|undefined>}>();

  constructor(private readonly db: Database, private readonly market: Market, private readonly router: (actor: string) => RoutingPort,
    private readonly pickupSecret: string,private readonly landmark?:(actor:string,point:Point)=>Promise<string|undefined>,private readonly traffic?:TrafficIntelligence,
    private readonly membershipGuard?:(actor:Actor,tx:DatabaseQuery)=>Promise<void>) {}

  async points() {
    return (await this.db.query(`SELECT id,label,jsonb_build_array(lon,lat) AS point FROM meeting_points
      WHERE vetted_at<=clock_timestamp() AND approved_until>clock_timestamp() ORDER BY label,id LIMIT 100`)).rows;
  }

  async search(actor: Actor, payload: unknown) {
    const value = tripSearch.parse(payload);
    if ('date' in value) return this.searchDay(actor,value);
    const from = new Date(value.start);
    const start = new Date(Math.max(from.getTime(), (await databaseTime(this.db)).getTime()));
    await this.checkOpen(this.db);
    const coordinates = (value: Endpoint) => typeof value === 'string' ? [null,null] : value.point;
    return (await this.db.query(`SELECT ${listColumns},a.name AS driver,v.state AS verification,capacity.available,${driverRatingColumns},${driverBadges}
      ${labels} JOIN managed_accounts owner ON owner.id=t.driver_id JOIN people a ON a.id=t.driver_id
      JOIN managed_driver_vehicles v ON v.actor_id=t.driver_id
      LEFT JOIN managed_rating_stats dr ON dr.actor_id=t.driver_id AND dr.role='driver'
      ${tripCapacity}
      WHERE ($2::uuid=t.pickup_id OR (abs(p.lon-$6::float8)<=0.008 AND abs(p.lat-$7::float8)<=0.007))
      AND ($3::uuid=t.dropoff_id OR (abs(d.lon-$8::float8)<=0.008 AND abs(d.lat-$9::float8)<=0.007))
      AND t.departure >= $4 AND t.departure < $4::timestamptz+interval '1 day'
      AND t.state='published' AND t.driver_id<>$1 AND owner.state='active' AND NOT owner.driver_suspended
      AND ${usableVehicle} AND v.revision=t.verification_revision
      AND (t.community_id IS NULL OR EXISTS (SELECT 1 FROM memberships h
        WHERE h.community_id=t.community_id AND h.actor_id=t.driver_id AND h.status='approved'))
      AND ${usableEndpoints}
      AND t.seats>=$5 AND capacity.available>=$5 AND ${visible} ORDER BY t.departure,t.id LIMIT 30`,
    [actor.id,typeof value.pickup === 'string' ? value.pickup : null,typeof value.dropoff === 'string' ? value.dropoff : null,
      start,value.seats,...coordinates(value.pickup),...coordinates(value.dropoff)])).rows;
  }

  private searchRoute(actor: Actor, pins: RidePins) {
    const key = JSON.stringify([actor.id,pins.pickup,pins.dropoff]);
    const now = Date.now();
    const cached = this.searchRoutes.get(key);
    if (cached && cached.expires>now) return cached.samples;
    const samples = Promise.resolve().then(() => this.router(actor.id).route([pins.pickup,pins.dropoff],'drive'))
      .then(route => route ? sampleRoad(route.lines,50) : [])
      .catch((error:unknown) => {
        this.searchRoutes.delete(key);
        if (error instanceof DomainError && (error.status===429 || error.status===503)) return [];
        throw error;
      });
    if (this.searchRoutes.size>=64) this.searchRoutes.delete(this.searchRoutes.keys().next().value!);
    this.searchRoutes.set(key,{expires:now+120000,samples});
    return samples;
  }

  private walkingRoute(actor:Actor,points:Point[]) {
    const key=JSON.stringify([actor.id,points]);
    const now=Date.now();
    const cached=this.walkingRoutes.get(key);
    if (cached && cached.expires>now) return cached.route;
    const route=Promise.resolve().then(()=>this.router(actor.id).route(points,'walk')).catch((error:unknown)=>{
      this.walkingRoutes.delete(key);
      if (error instanceof DomainError && (error.status===429 || error.status===503)) return null;
      throw error;
    });
    if (this.walkingRoutes.size>=256) this.walkingRoutes.delete(this.walkingRoutes.keys().next().value!);
    this.walkingRoutes.set(key,{expires:now+120000,route});
    return route;
  }

  private meetingLabel(actor:Actor,point:Point) {
    if(!this.landmark)return Promise.resolve(undefined);
    const key=point.map(coordinate=>coordinate.toFixed(5)).join(',');
    const now=Date.now(),cached=this.landmarkLabels.get(key);
    if(cached&&cached.expires>now)return cached.label;
    const label=Promise.resolve().then(()=>this.landmark!(actor.id,point)).catch((error:unknown)=>{
      this.landmarkLabels.delete(key);
      if(error instanceof DomainError&&(error.status===429||error.status===503))return undefined;
      throw error;
    });
    if(this.landmarkLabels.size>=256)this.landmarkLabels.delete(this.landmarkLabels.keys().next().value!);
    this.landmarkLabels.set(key,{expires:now+600000,label});
    return label;
  }

  private async searchDay(actor: Actor, value: { date:string; timeZone:string; seats:number; pins?:RidePins; page:number; country?:string;remember?:boolean;alertLabels?:{pickup:string;dropoff:string} }) {
    const { rows:[{ start,end,previousStart,followingEnd,open }] } = await this.db.query<{ start:Date; end:Date; previousStart:Date; followingEnd:Date; open:boolean|null }>(`SELECT
      ($1::date::timestamp AT TIME ZONE $2) AS start,
      (($1::date+1)::timestamp AT TIME ZONE $2) AS "end",
      (($1::date-$3::int)::timestamp AT TIME ZONE $2) AS "previousStart",
      (($1::date+1+$3::int)::timestamp AT TIME ZONE $2) AS "followingEnd",
      (SELECT open FROM managed_market_policy WHERE singleton) AS open`, [value.date,value.timeZone,alternativeDays]);
    if (!open) throw new DomainError(503,'MARKET_CLOSED','Real ride bookings are currently closed.');
    const samples = value.pins ? await this.searchRoute(actor,value.pins) : [];
    const exact = await this.searchWindow(actor,value,start,end,samples);
    if (exact.rides.length || exact.more) return {...exact,nextRides:[],alternativeRides:[]};
    const alert=value.remember&&value.pins?await saveRideAlert(this.db,actor,{...value,pins:value.pins},start,end,samples):undefined;
    const alternate={...value,page:0};
    const [previous,following]=await Promise.all([
      this.searchWindow(actor,alternate,previousStart,start,samples,true),
      this.searchWindow(actor,alternate,end,followingEnd,samples),
    ]);
    return {...exact,alert,nextRides:following.rides,alternativeRides:[...previous.rides,...following.rides]};
  }

  private async searchWindow(actor:Actor,value:{ seats:number; pins?:RidePins; page:number; country?:string },start:Date,end:Date,samples:Point[],latestFirst=false) {
    const count = value.pins ? routeCandidates : pageSize;
    const offset = value.page*count;
    const anchors = corridorAnchors(samples);
    const boxes = value.pins ? [nearbyBox(value.pins.pickup,accessRadius(value.pins)),
      nearbyBox(value.pins.dropoff,accessRadius(value.pins))] : [];
    boxes.push(...anchors.map(point => nearbyBox(point,corridorRadius)));
    const adjacent = 't.route_bounds && $8::box AND t.route_bounds && $9::box';
    const corridor = anchors.length ? `((${adjacent}) OR (t.route_bounds && $10::box AND t.route_bounds && $11::box))` : `(${adjacent})`;
    const capacity = value.pins ? `t.route->'lines' AS lines,COALESCE((SELECT jsonb_agg(to_jsonb(s))
      FROM (${reservedSegments} WHERE b.trip_id=t.id AND b.state='confirmed') s),'[]'::jsonb) AS reserved` : 'capacity.available';
    const results = await this.db.query<{ lines?:Point[][]; reserved?:Segment[]; departure:Date; arrival:Date; id:string; seats:number; fare_minor:number; state:string; progress_mm:number|string; checked_at:Date }>(`SELECT ${listColumns},
      a.name AS driver,v.state AS verification,${capacity},${driverRatingColumns},${driverBadges},t.progress_mm,clock_timestamp() AS checked_at
      ${labels} JOIN managed_accounts owner ON owner.id=t.driver_id JOIN people a ON a.id=t.driver_id
      JOIN managed_driver_vehicles v ON v.actor_id=t.driver_id
      LEFT JOIN managed_rating_stats dr ON dr.actor_id=t.driver_id AND dr.role='driver'
      ${value.pins ? '' : tripCapacity}
      WHERE ${value.pins ? `t.arrival >= $2 AND ${corridor}` : 't.departure >= $2'}
      AND t.departure < $3 AND ((t.state='published' AND t.departure>clock_timestamp())
        ${value.pins ? "OR (t.state='active' AND t.arrival>clock_timestamp())" : ''})
      AND t.driver_id<>$1 AND owner.state='active' AND NOT owner.driver_suspended
      AND ${usableVehicle} AND v.revision=t.verification_revision AND ${usableEndpoints}
      AND ($7::text IS NULL OR t.country_code=$7)
      AND (t.community_id IS NULL OR EXISTS (SELECT 1 FROM memberships h
        WHERE h.community_id=t.community_id AND h.actor_id=t.driver_id AND h.status='approved'))
      AND t.seats >=$4 ${value.pins ? '' : 'AND capacity.available >=$4'} AND ${visible}
      ORDER BY t.departure ${latestFirst?'DESC':'ASC'},t.id LIMIT $5 OFFSET $6`,
    [actor.id,start,end,value.seats,count+1,offset,value.country ?? null,...boxes]);
    if (!value.pins) return { rides:results.rows.slice(0,pageSize).map(({progress_mm:_,checked_at:__,...ride})=>ride),more:results.rows.length>pageSize,partial:false };
    const pins = value.pins;
    const matched = results.rows.slice(0,routeCandidates).flatMap(({ lines,reserved,progress_mm,checked_at,...ride }) => {
      const result = lines ? matchRideRoute(lines,pins,samples) : null;
      if (!result || !lines) return [];
      const total = pathLength(lines);
      if(!pickupAhead({...ride,progress_mm},result.range.pickup,total,checked_at))return [];
      const estimatedPickup = new Date(ride.departure.getTime() + result.range.pickup / 1000 / total *
        (ride.arrival.getTime()-ride.departure.getTime()));
      if (estimatedPickup < start || estimatedPickup >= end) return [];
      const available = availableSeats(ride.seats,reserved || [],result.range.pickup,result.range.dropoff);
      const fareMinor=contributionForSegment(ride.fare_minor,(result.range.dropoff-result.range.pickup)/1000,total);
      return available >= value.seats ? [{ ...ride,available,match:{ ...result.match,fareMinor,estimatedPickup:estimatedPickup.toISOString() } }] : [];
    }).sort((a,b) => (b.match.matchPercent ?? b.match.coveragePercent ?? -1)-(a.match.matchPercent ?? a.match.coveragePercent ?? -1) ||
      a.match.pickupDistance+a.match.dropoffDistance-b.match.pickupDistance-b.match.dropoffDistance ||
      a.departure.valueOf()-b.departure.valueOf() || a.id.localeCompare(b.id));
    return { rides:matched,more:results.rows.length>count,partial:!anchors.length };
  }

  async contact(actor: Actor) {
    const {rows:[account]} = await this.db.query('SELECT ride_phone AS phone FROM managed_accounts WHERE id=$1 AND state=\'active\'',[actor.id]);
    if (!account) throw missing();
    return account;
  }

  async saveContact(actor: Actor, payload: unknown) {
    const { phone } = ridePhoneInput.parse(payload);
    const {rows:[account]} = await this.db.query(`UPDATE managed_accounts SET ride_phone=$2 WHERE id=$1 AND state='active'
      RETURNING ride_phone AS phone`,[actor.id,phone]);
    if (!account) throw missing();
    return account;
  }

  async mine(actor: Actor) {
    return (await this.db.query(`SELECT ${listColumns},t.driver_id=$1 AS is_driver,
      (SELECT json_build_object('label',a.label,'gain',a.gain,'metres',a.alternative->'metres') FROM route_advice a
       WHERE a.trip_id=t.id AND t.driver_id=$1 AND t.state='published' AND t.departure>now() AND a.gain>0
       AND a.checked_at>now()-interval '2 minutes' AND NOT EXISTS(SELECT FROM managed_trip_bookings WHERE trip_id=t.id)) AS advice,b.state AS booking_state,b.id AS booking_id
      ${labels} LEFT JOIN managed_trip_bookings b ON b.trip_id=t.id AND b.passenger_id=$1
      WHERE t.driver_id=$1 OR b.id IS NOT NULL ORDER BY t.departure DESC,t.id LIMIT 60`, [actor.id])).rows;
  }

  async meetingPlan(actor:Actor,id:string,payload:unknown):Promise<MeetingPlan> {
    const {requested,proposed,seats}=z.object({requested:ridePins,proposed:ridePins.optional(),seats:z.number().int().min(1).max(6)}).strict().parse(payload);
    await this.checkOpen(this.db);
    const trip=(await this.db.query<Trip>('SELECT * FROM managed_trips WHERE id=$1',[id])).rows[0];
    if (!trip || trip.driver_id===actor.id) throw missing();
    await this.accessCommunity(this.db,actor.id,trip.community_id);
    if (!['published','active'].includes(trip.state)) throw missing();
    const lines=trip.route.lines;
    const baseline=routeMatch(lines,requested) ?? partialMatch(lines,requested,await this.searchRoute(actor,requested)) ??
      (proposed ? routeMatch(lines,proposed) : null);
    if (!baseline) throw blocked('This ride no longer matches your route. Search again.');
    await this.bookable(this.db,trip,actor.id,seats,baseline.range);
    const {rows:reserved}=await this.db.query<Segment & Row>(`${reservedSegments} WHERE b.trip_id=$1 AND b.state='confirmed'`,[id]);
    const routing:RoutingPort={route:(points)=>this.walkingRoute(actor,points)};
    const selected=await optimizeWalkingMeetings(lines,requested,baseline,trip.seats,seats,reserved,routing);
    const refreshed=(await this.db.query<Trip>('SELECT * FROM managed_trips WHERE id=$1',[id])).rows[0];
    if(!refreshed)throw missing();
    await this.bookable(this.db,refreshed,actor.id,seats,selected.range);
    [selected.match.pickupLabel,selected.match.dropoffLabel]=await Promise.all([
      this.meetingLabel(actor,selected.match.pickup),this.meetingLabel(actor,selected.match.dropoff),
    ]);
    const total=pathLength(lines);
    selected.match.fareMinor=contributionForSegment(trip.fare_minor,(selected.range.dropoff-selected.range.pickup)/1000,total);
    selected.match.estimatedPickup=new Date(refreshed.departure.getTime()+selected.range.pickup/1000/total*(refreshed.arrival.getTime()-refreshed.departure.getTime())).toISOString();
    const signed:SignedMeetingPlan={...selected,actorId:actor.id,tripId:id,expires:Date.now()+30*minute};
    const body=Buffer.from(JSON.stringify(signed)).toString('base64url');
    const signature=createHmac('sha256',this.pickupSecret).update('meeting-plan:'+body).digest('base64url');
    return {match:selected.match,token:body+'.'+signature};
  }

  private verifyMeetingPlan(token:string,actor:Actor,trip:Trip):SegmentMatch {
    const invalid=()=>blocked('Your meeting point plan has expired. Refresh it and try again.');
    const [body,signature,...rest]=token.split('.');
    if (!body || !signature || rest.length) throw invalid();
    const expected=createHmac('sha256',this.pickupSecret).update('meeting-plan:'+body).digest();
    const provided=Buffer.from(signature,'base64url');
    if (provided.length!==expected.length || !timingSafeEqual(provided,expected)) throw invalid();
    let value:SignedMeetingPlan;
    try { value=JSON.parse(Buffer.from(body,'base64url').toString('utf8')); } catch { throw invalid(); }
    if (value.actorId!==actor.id || value.tripId!==trip.id || value.expires<=Date.now()) throw invalid();
    return {match:value.match,range:value.range};
  }

  async resumeAfterSignIn(actor: Actor, destination: string) {
    const match = /^\/trip\/([^/]+)\/?$/.exec(destination.split(/[?#]/,1)[0]);
    if (!match) return destination;
    const id = z.uuid().safeParse(match[1]);
    const finder = '/find?notice=ride-unavailable';
    if (!id.success) return finder;
    try {
      await this.view(actor,id.data);
      return destination;
    } catch (error) {
      if (error instanceof DomainError && error.status===404) return finder;
      throw error;
    }
  }

  async view(actor: Actor, id: string) {
    const details = (await this.db.query<Trip>(`SELECT t.*,p.label AS pickup,d.label AS dropoff,a.name AS driver,v.state AS verification,${driverRatingColumns},${driverBadges},
      jsonb_build_array(p.lon,p.lat) AS pickup_point,jsonb_build_array(d.lon,d.lat) AS dropoff_point
       ${labels} JOIN people a ON a.id=t.driver_id JOIN managed_driver_vehicles v ON v.actor_id=t.driver_id
       JOIN managed_accounts owner ON owner.id=t.driver_id LEFT JOIN managed_rating_stats dr ON dr.actor_id=t.driver_id AND dr.role='driver' WHERE t.id=$2 AND
       (t.driver_id=$1 OR EXISTS (SELECT 1 FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.passenger_id=$1)
        OR (((t.state='published' AND t.departure>clock_timestamp()) OR (t.state='active' AND t.arrival>clock_timestamp())) AND ${visible} AND owner.state='active' AND NOT owner.driver_suspended
          AND v.revision=t.verification_revision AND ${usableVehicle} AND ${usableEndpoints}
          AND EXISTS (SELECT 1 FROM managed_market_policy m WHERE m.open)))`, [actor.id,id])).rows[0];
    if (!details) throw missing();
    const owner = details.driver_id === actor.id;
    const bookings = (await this.db.query(`SELECT b.id,b.seats,b.state,b.picked_up_at,b.dropped_off_at,p.name,
      CASE WHEN $2 THEN b.meeting_segment-'requestedPins' ELSE b.meeting_segment END AS meeting_segment,
      b.segment_start_mm,b.segment_end_mm,
      b.fare_minor,b.fare_ceiling_minor,b.fare_revision,b.fare_proposer,rr.rating AS given_rating,
      ${paidMember('b.passenger_id')} AS passenger_member,
      COALESCE(pr.rating_count,0)::int AS passenger_rating_count,CASE WHEN pr.rating_count>0 THEN round(pr.rating_sum::numeric/pr.rating_count,1)::float8 END AS passenger_rating,
      CASE WHEN $2 AND b.state='confirmed' AND contact_trip.state IN ('published','active')
        AND contact_trip.arrival>clock_timestamp()-interval '4 hours' AND passenger.state='active' THEN passenger.ride_phone END AS passenger_phone
      FROM managed_trip_bookings b JOIN managed_trips contact_trip ON contact_trip.id=b.trip_id
      JOIN people p ON p.id=b.passenger_id JOIN managed_accounts passenger ON passenger.id=b.passenger_id
      LEFT JOIN managed_rating_stats pr ON pr.actor_id=b.passenger_id AND pr.role='passenger'
      LEFT JOIN managed_ride_ratings rr ON rr.booking_id=b.id AND rr.rater_id=$3
      WHERE b.trip_id=$1 AND ($2 OR b.passenger_id=$3)
      ORDER BY b.id LIMIT 100`, [id,owner,actor.id])).rows;
    const confirmed = !owner && bookings.some(booking => ['confirmed','completed'].includes(String(booking.state)));
    const vehicle = owner || confirmed ? (await this.db.query<{ vehicle: string; plate: string;vehicle_type:'car'|'motorcycle'|null }>(
      'SELECT vehicle,plate,vehicle_type FROM managed_driver_vehicles WHERE actor_id=$1 AND revision=$2', [details.driver_id,details.verification_revision])).rows[0] : undefined;
    const driverContact = !owner && bookings.some(booking => booking.state==='confirmed') ? (await this.db.query<{driver_phone:string}>(`SELECT d.ride_phone AS driver_phone
      FROM managed_trips t JOIN managed_accounts d ON d.id=t.driver_id AND d.state='active'
      JOIN managed_trip_bookings b ON b.trip_id=t.id AND b.passenger_id=$2 AND b.state='confirmed'
      WHERE t.id=$1 AND t.state IN ('published','active') AND t.arrival>clock_timestamp()-interval '4 hours'
      AND d.ride_phone IS NOT NULL`,[id,actor.id])).rows[0] : undefined;
    const { pickup, dropoff, departure, arrival, driver, seats, state, verification, fare_minor, currency } = details;
    const itinerary=owner ? buildDriverItinerary({pickup:details.pickup_point as Point,dropoff:details.dropoff_point as Point,
      pickupLabel:String(pickup),dropoffLabel:String(dropoff),state,route:details.route,bookings:bookings as unknown as ManagedBooking[]}) : undefined;
    return { id, pickup, dropoff, departure, arrival, driver, seats, state, verification, fare_minor,currency,driver_id: details.driver_id, is_driver: owner,
      driver_rating:details.driver_rating,driver_rating_count:details.driver_rating_count,driver_member:details.driver_member,driver_verified:details.driver_verified,
      country_code:details.country_code,bookings, ...vehicle, ...driverContact,
      ...(owner || confirmed ? { lines: details.route.lines,pickup_point:details.pickup_point,dropoff_point:details.dropoff_point,
        route_metres:details.route.metres,route_seconds:details.route.seconds } : {}),
      ...(itinerary ? {itinerary:{...itinerary,version:createHash('sha256').update(JSON.stringify(itinerary)).digest('hex')},sharing_id:state==='active'?details.sharing_epoch:null} : {}) };
  }

  async publish(actor: Actor, key: string, payload: unknown) {
    const value = tripInput.parse(payload);
    const previous = await this.market.previousCommand<{ id: string }>(actor,key,'managed/publish',value);
    if (previous) return previous;
    const departure = new Date(value.departure);
    const time = await databaseTime(this.db);
    if (departure <= time || departure.getTime() > time.getTime()+30*86400000)
      throw blocked('Choose a departure within the next 30 days.');
    await this.checkOpen(this.db);
    await this.validVehicle(this.db,actor.id,departure,value.seats);
    const pickup = typeof value.pickup === 'string' ? await this.point(this.db,value.pickup,departure) : value.pickup.point;
    const dropoff = typeof value.dropoff === 'string' ? await this.point(this.db,value.dropoff,departure) : value.dropoff.point;
    if (value.country && (!withinCountryExtent(value.country,pickup) || !withinCountryExtent(value.country,dropoff)))
      throw blocked('Choose pickup and drop-off locations within the selected country.');
    if (pickup.every((item,index) => item === dropoff[index])) throw blocked('Choose two different locations.');
    const {route,other,label}=await plan(this.db,this.router(actor.id),pickup,dropoff,departure);
    if (!route || route.metres < 1 || route.metres > maxRoadMetres || route.seconds < 1 || route.seconds > maxRoadSeconds)
      throw blocked('A supported road route could not be found.');
    const arrival = new Date(departure.getTime()+route.seconds*1000);
    return this.market.mutate(actor,key,'managed/publish',value,async tx => {
      await this.membershipGuard?.(actor,tx);
      await this.checkOpen(tx);
      if (departure <= await databaseTime(tx)) throw blocked('This departure is already in the past.');
      const vehicle = await this.validVehicle(tx,actor.id,arrival,value.seats);
      const registered=vehicle.registration_region.split('-')[0].toLowerCase();
      const country=value.country ?? (isCountryCode(registered) ? registered : null);
      const contribution=value.contribution ?? {currency:country ? countryCurrency(country) ?? 'USD' : 'USD',costMinor:0,seatMinor:0};
      if (contribution.seatMinor>0 && country && !countryMap[country].currencies.includes(contribution.currency))
        throw blocked('Choose a currency used in your selected country.');
      await this.accessCommunity(tx,actor.id,value.community);
      await this.checkOverlap(tx,actor.id,departure,arrival);
      const pickupId = await this.saveEndpoint(tx,value.pickup,arrival);
      const dropoffId = await this.saveEndpoint(tx,value.dropoff,arrival);
      const id = randomUUID();
      await tx.query(`INSERT INTO managed_trips(id,driver_id,verification_revision,pickup_id,dropoff_id,departure,arrival,seats,route,community_id,currency,cost_minor,fare_minor,country_code)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id,actor.id,vehicle.revision,pickupId,dropoffId,departure,arrival,value.seats,JSON.stringify(route),value.community,
        contribution.currency,contribution.costMinor ?? 0,contribution.seatMinor,country]);
      if(other)await tx.query('INSERT INTO route_advice(trip_id,alternative,label) VALUES($1,$2,$3)',[id,JSON.stringify(other),label]);
      await enqueueRideAlertScan(tx,id);
      return { id };
    });
  }

  async command(tx: DatabaseQuery, actor: Actor, action: string, payload: unknown) {
    if(action==='switch-route'){
      const {id}=z.object({id:z.uuid()}).strict().parse(payload);
      await this.checkOpen(tx);
      const trip=await this.trip(tx,id);
      if(trip.driver_id!==actor.id)throw forbidden();
      await this.accessCommunity(tx,actor.id,trip.community_id);
      const option=(await tx.query<{alternative:RoadRoute}>('SELECT alternative FROM route_advice WHERE trip_id=$1 AND gain>0 FOR UPDATE',[id])).rows[0];
      if(!option||trip.state!=='published'||trip.departure<=await databaseTime(tx)||
        (await tx.query('SELECT 1 FROM managed_trip_bookings WHERE trip_id=$1',[id])).rows.length||
        await demand(tx,{...trip,trip_id:id,alternative:option.alternative,notified:true,country_code:typeof trip.country_code==='string'?trip.country_code:null})<=0)
        throw blocked('The route suggestion is no longer available.');
      const arrival=new Date(+trip.departure+option.alternative.seconds*1000);
      if(Math.floor(+arrival/60000)!==Math.floor(+trip.arrival/60000))throw blocked('Arrival changed.');
      await this.checkOverlap(tx,actor.id,trip.departure,arrival,id);
      await this.validVehicle(tx,actor.id,arrival,trip.seats);
      await this.point(tx,trip.pickup_id,arrival);
      await this.point(tx,trip.dropoff_id,arrival);
      await tx.query('UPDATE managed_trips SET route=$2,arrival=$3 WHERE id=$1',[id,JSON.stringify(option.alternative),arrival]);
      await tx.query('DELETE FROM route_advice WHERE trip_id=$1',[id]);
      await enqueueRideAlertScan(tx,id);
      return {id};
    }
    if (action === 'request') {
      await this.membershipGuard?.(actor,tx);
      const value = z.object({ id: z.uuid(), seats: z.number().int().min(1).max(6), pins:ridePins.optional(),requestedPins:ridePins.optional(),
        meetingPlan:z.string().max(4096).optional(),fareMinor:minorAmount.optional(),journeyDate:z.iso.date().optional() }).strict().parse(payload);
      await this.checkOpen(tx);
      const trip = await this.trip(tx,value.id);
      if (trip.driver_id === actor.id) throw forbidden();
      const segment = value.meetingPlan ? this.verifyMeetingPlan(value.meetingPlan,actor,trip) : value.pins ? routeMatch(trip.route.lines,value.pins) : null;
      if (value.pins && !segment) throw blocked('This ride no longer matches those pickup and drop-off points. Search again.');
      if (segment && !value.meetingPlan) {
        const requested=value.requestedPins ?? value.pins!;
        segment.match.requestedPins=requested;
        segment.match.pickupDistance=Math.round(metresBetween(requested.pickup,segment.match.pickup));
        segment.match.dropoffDistance=Math.round(metresBetween(requested.dropoff,segment.match.dropoff));
      }
      await this.bookable(tx,trip,actor.id,value.seats,segment?.range || fullRide);
      await this.checkOverlap(tx,actor.id,trip.departure,trip.arrival);
      const groupPins=segment?.match.requestedPins;
      const requestGroup=value.journeyDate&&groupPins?createHash('sha256').update(JSON.stringify([value.journeyDate,
        groupPins.pickup.map(coordinate=>coordinate.toFixed(4)),groupPins.dropoff.map(coordinate=>coordinate.toFixed(4))])).digest('hex'):null;
      if(requestGroup&&(await tx.query("SELECT 1 FROM managed_trip_bookings WHERE passenger_id=$1 AND request_group=$2 AND state='confirmed' LIMIT 1",[actor.id,requestGroup])).rows.length)
        throw blocked('You already have a confirmed ride for this journey.');
      const existing = (await tx.query<Booking>('SELECT * FROM managed_trip_bookings WHERE trip_id=$1 AND passenger_id=$2', [trip.id,actor.id])).rows[0];
      if (existing && existing.state !== 'cancelled') throw blocked('You already have a request for this ride.');
      if (!existing && (await tx.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM managed_trip_bookings WHERE trip_id=$1',[trip.id])).rows[0].count >= 100)
        throw blocked('This ride cannot accept more seat requests.');
      const id = existing?.id || randomUUID();
      const listed=segment ? contributionForSegment(trip.fare_minor,(segment.range.dropoff-segment.range.pickup)/1000,pathLength(trip.route.lines)) : trip.fare_minor;
      if (trip.fare_minor>0 && value.fareMinor===undefined) throw blocked('Review and submit your price per seat.');
      const offer=value.fareMinor ?? listed;
      if (!trip.fare_minor && offer>0) throw blocked('This ride was listed as free.');
      const revision=(existing?.fare_revision ?? 0)+1;
      await tx.query(`INSERT INTO managed_trip_bookings(id,trip_id,passenger_id,seats,meeting_segment,segment_start_mm,segment_end_mm,
        fare_minor,fare_ceiling_minor,fare_revision,fare_proposer,request_group)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'passenger',$11) ON CONFLICT (trip_id,passenger_id) DO UPDATE
        SET state='pending',seats=EXCLUDED.seats,meeting_segment=EXCLUDED.meeting_segment,
        segment_start_mm=EXCLUDED.segment_start_mm,segment_end_mm=EXCLUDED.segment_end_mm,
        fare_minor=EXCLUDED.fare_minor,fare_ceiling_minor=EXCLUDED.fare_ceiling_minor,fare_revision=EXCLUDED.fare_revision,fare_proposer='passenger',request_group=EXCLUDED.request_group`,
      [id,trip.id,actor.id,value.seats,segment && JSON.stringify(segment.match),segment?.range.pickup ?? null,segment?.range.dropoff ?? null,
        offer,listed,revision,requestGroup]);
      if (trip.fare_minor>0) await this.recordFare(tx,id,revision,actor.id,offer);
      await managedEvent(tx,trip.state==='active'?'ManagedActiveSeatRequested':'ManagedSeatRequested',trip.id,[trip.driver_id]);
      return { id };
    }
    if (action==='counter-fare' || action==='accept-fare') {
      const value=z.object({ id:z.uuid(),revision:z.number().int().positive(),fareMinor:minorAmount.optional() }).strict().parse(payload);
      const reference=(await tx.query<{trip_id:string}>('SELECT trip_id FROM managed_trip_bookings WHERE id=$1',[value.id])).rows[0];
      if (!reference) throw missing();
      const trip=await this.trip(tx,reference.trip_id);
      const booking=(await tx.query<Booking>('SELECT * FROM managed_trip_bookings WHERE id=$1',[value.id])).rows[0];
      if (!booking) throw missing();
      const party=actor.id===trip.driver_id ? 'driver' : actor.id===booking.passenger_id ? 'passenger' : null;
      if (!party) throw missing();
      await this.checkOpen(tx);
      if (trip.fare_minor===0 || booking.state!=='pending' || !['published','active'].includes(trip.state) || booking.fare_revision!==value.revision ||
        booking.fare_proposer===party) throw blocked('Refresh the current offer before responding.');
      await this.bookable(tx,trip,booking.passenger_id,booking.seats,{
        pickup:booking.segment_start_mm ?? fullRide.pickup,dropoff:booking.segment_end_mm ?? fullRide.dropoff });
      if (action==='accept-fare') {
        if (value.fareMinor!==undefined) throw blocked('Accept the currently displayed offer.');
        await this.confirmBooking(tx,trip,booking,party==='driver' ? booking.passenger_id : trip.driver_id);
      } else {
        if (value.fareMinor===undefined || value.fareMinor===booking.fare_minor)
          throw blocked('Choose a different price per seat.');
        const revision=booking.fare_revision+1;
        await tx.query('UPDATE managed_trip_bookings SET fare_minor=$2,fare_revision=$3,fare_proposer=$4 WHERE id=$1',
          [booking.id,value.fareMinor,revision,party]);
        await this.recordFare(tx,booking.id,revision,actor.id,value.fareMinor);
        await managedEvent(tx,'ManagedFareOffered',trip.id,[party==='driver' ? booking.passenger_id : trip.driver_id]);
      }
      return { id:booking.id };
    }
    const { id } = tripId.parse(payload);
    if (['accept','decline','cancel-booking','drop-off'].includes(action)) {
      const reference = (await tx.query<{trip_id:string}>('SELECT trip_id FROM managed_trip_bookings WHERE id=$1', [id])).rows[0];
      if (!reference) throw missing();
      const trip = await this.trip(tx,reference.trip_id);
      const booking = (await tx.query<Booking>('SELECT * FROM managed_trip_bookings WHERE id=$1', [id])).rows[0];
      if (!booking) throw missing();
      if (action === 'drop-off') {
        if (trip.driver_id !== actor.id) throw missing();
        if (booking.state === 'completed' && booking.picked_up_at) return { id };
        if (trip.state !== 'active' || booking.state !== 'confirmed' || !booking.picked_up_at)
          throw blocked('Verify pickup before marking this passenger as dropped off.');
        await tx.query("UPDATE managed_trip_bookings SET state='completed',dropped_off_at=clock_timestamp() WHERE id=$1",[id]);
        await tx.query('UPDATE managed_trips SET progress_mm=GREATEST(progress_mm,$2) WHERE id=$1',[trip.id,booking.segment_end_mm??Math.floor(pathLength(trip.route.lines)*1000)]);
        await closeRideAlerts(tx,trip,booking);
        await managedEvent(tx,'ManagedPassengerDroppedOff',trip.id,[booking.passenger_id]);
      } else if (action === 'cancel-booking') {
        if (booking.passenger_id !== actor.id) throw missing();
        const scheduled=trip.state==='published' && ['pending','confirmed'].includes(booking.state);
        const unboarded=trip.state==='active' && ['pending','confirmed'].includes(booking.state) && !booking.picked_up_at;
        if (!scheduled && !unboarded) throw blocked('Contact safety support about an onboard or closed ride.');
        await tx.query("UPDATE managed_trip_bookings SET state='cancelled' WHERE id=$1", [id]);
        if(trip.state==='published')await enqueueRideAlertScan(tx,trip.id);
        await managedEvent(tx,'ManagedBookingCancelled',trip.id,[trip.driver_id]);
      } else {
        if (trip.driver_id !== actor.id) throw missing();
        if (booking.state !== 'pending' || !['published','active'].includes(trip.state)) throw blocked('This request has already been decided.');
        if (action === 'accept') {
          if (trip.fare_minor>0) throw blocked('Accept the displayed contribution offer to confirm this booking.');
          await this.checkOpen(tx);
          await this.bookable(tx,trip,booking.passenger_id,booking.seats,{
            pickup:booking.segment_start_mm ?? fullRide.pickup,dropoff:booking.segment_end_mm ?? fullRide.dropoff });
          await this.confirmBooking(tx,trip,booking,booking.passenger_id);
        } else {
          await tx.query("UPDATE managed_trip_bookings SET state='declined' WHERE id=$1",[id]);
          await managedEvent(tx,'ManagedBookingDeclined',trip.id,[booking.passenger_id]);
        }
      }
      return { id };
    }
    const trip = await this.trip(tx,id);
    if (trip.driver_id !== actor.id) throw missing();
    if (action === 'cancel-trip') {
      if (trip.state !== 'published') throw blocked('Only a scheduled ride can be cancelled.');
      await cancelManagedTrip(tx,id);
    } else if (action === 'start') {
      const now = await databaseTime(tx);
      if (trip.state !== 'published') throw blocked('Only a scheduled ride can be started.');
      const arrival = new Date(now.getTime()+trip.route.seconds*1000);
      const vehicle = await this.validVehicle(tx,actor.id,arrival,trip.seats);
      if (vehicle.revision !== trip.verification_revision) throw blocked('The vehicle verification changed after publishing.');
      await this.point(tx,trip.pickup_id,arrival);
      await this.point(tx,trip.dropoff_id,arrival);
      if ((await tx.query("SELECT 1 FROM managed_trips WHERE driver_id=$1 AND state='active' LIMIT 1", [actor.id])).rows.length)
        throw blocked('Finish your active ride first.');
      const confirmed = (await tx.query<{ passenger_id: string }>(
        "SELECT passenger_id FROM managed_trip_bookings WHERE trip_id=$1 AND state='confirmed'", [id])).rows;
      const start = now;
      for (const participant of [actor.id,...confirmed.map(row => row.passenger_id)])
        await this.checkOverlap(tx,participant,start,arrival,id);
      const sharingId=randomUUID();
      await tx.query("UPDATE managed_trips SET state='active',departure=$2,arrival=$3,sharing_epoch=$4,progress_mm=0 WHERE id=$1", [id,start,arrival,sharingId]);
      const pending=(await tx.query<{passenger_id:string}>("UPDATE managed_trip_bookings SET state='declined' WHERE trip_id=$1 AND state='pending' AND COALESCE(segment_start_mm,0)=0 RETURNING passenger_id", [id])).rows;
      if (confirmed.length) await managedEvent(tx,'ManagedTripStarted',id,confirmed.map(row=>row.passenger_id));
      if (pending.length) await managedEvent(tx,'ManagedBookingDeclined',id,pending.map(row=>row.passenger_id));
      return {id,sharingId};
    } else if (action === 'finish') {
      if (trip.state !== 'active') throw blocked('This ride is not active.');
      await tx.query("UPDATE managed_trips SET state='completed',sharing_epoch=NULL WHERE id=$1", [id]);
      const finished=(await tx.query<Booking>(`UPDATE managed_trip_bookings SET state=CASE WHEN picked_up_at IS NULL THEN 'no-show' ELSE 'completed' END,
        dropped_off_at=CASE WHEN picked_up_at IS NOT NULL THEN clock_timestamp() END
        WHERE trip_id=$1 AND state='confirmed' RETURNING *`, [id])).rows;
      for(const booking of finished.sort((a,b)=>a.passenger_id.localeCompare(b.passenger_id)))await closeRideAlerts(tx,trip,booking);
      if(finished.length) await managedEvent(tx,'ManagedTripCompleted',id,finished.map(row=>row.passenger_id));
      const pending=(await tx.query<{passenger_id:string}>("UPDATE managed_trip_bookings SET state='declined' WHERE trip_id=$1 AND state='pending' RETURNING passenger_id",[id])).rows;
      if(pending.length)await managedEvent(tx,'ManagedBookingDeclined',id,pending.map(row=>row.passenger_id));
      await tx.query('DELETE FROM managed_trip_location WHERE trip_id=$1', [id]);
    } else if (action === 'share-start') {
      if (trip.state !== 'active') throw blocked('Start the ride before sharing your location.');
      const sharingId = randomUUID();
      await tx.query('DELETE FROM managed_trip_location WHERE trip_id=$1', [id]);
      await tx.query('UPDATE managed_trips SET sharing_epoch=$2 WHERE id=$1', [id,sharingId]);
      return { id, sharingId };
    } else if (action === 'stop-sharing') {
      await tx.query('UPDATE managed_trips SET sharing_epoch=NULL WHERE id=$1', [id]);
      await tx.query('DELETE FROM managed_trip_location WHERE trip_id=$1', [id]);
    } else throw missing();
    return { id };
  }

  async updateLocation(actor: Actor, id: string, body: unknown) {
    const value = tripLocation.parse(body);
    const updated=await this.db.transaction(async tx => {
      const trip = (await tx.query<Trip>('SELECT * FROM managed_trips WHERE id=$1 AND driver_id=$2 FOR UPDATE', [id,actor.id])).rows[0];
      if (!trip || trip.state !== 'active' || trip.sharing_epoch !== value.sharingId) throw missing();
      const now = await databaseTime(tx);
      const captured = new Date(value.capturedAt);
      if (now.getTime() > trip.arrival.getTime()+4*3600000 || captured.getTime()<now.getTime()-45*1000 || captured.getTime()>now.getTime()+15*1000)
        throw blocked('This location update is outside the active tracking window.');
      const previous=this.traffic?(await tx.query<{lon:number;lat:number;accuracy:number;captured_at:Date}>(
        'SELECT lon,lat,accuracy,captured_at FROM managed_trip_location WHERE trip_id=$1',[id])).rows[0]:undefined;
      const result = await tx.query(`INSERT INTO managed_trip_location(trip_id,lon,lat,accuracy,captured_at)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (trip_id) DO UPDATE
        SET lon=EXCLUDED.lon,lat=EXCLUDED.lat,accuracy=EXCLUDED.accuracy,captured_at=EXCLUDED.captured_at,received_at=clock_timestamp()
        WHERE managed_trip_location.captured_at<EXCLUDED.captured_at
        AND managed_trip_location.received_at<=clock_timestamp()-interval '4 seconds' RETURNING trip_id`,
      [id,...value.point,value.accuracy,captured]);
      const accepted=Boolean(result.rows.length);
      if(accepted){
        const nearest=projections(trip.route.lines,value.point,Math.max(50,value.accuracy)).sort((a,b)=>a.metresFromPath-b.metresFromPath||a.progress-b.progress)[0];
        if(nearest)await tx.query('UPDATE managed_trips SET progress_mm=$2 WHERE id=$1 AND progress_mm<$2',[id,Math.floor(nearest.progress*1000)]);
      }
      if(!accepted||!previous)return {accepted};
      const stops=(await tx.query<{start:number|string|null;end:number|string|null}>(`SELECT segment_start_mm AS start,segment_end_mm AS end FROM managed_trip_bookings
        WHERE trip_id=$1 AND state IN ('confirmed','completed')`,[id])).rows.flatMap(row=>[row.start,row.end]).filter(value=>value!==null).map(value=>Number(value)/1000);
      const probe:Probe={point:[previous.lon,previous.lat],accuracy:previous.accuracy,capturedAt:previous.captured_at};
      return {accepted,route:trip.route,previous:probe,current:{point:value.point,accuracy:value.accuracy,capturedAt:captured},stops};
    });
    if(updated.route&&updated.previous&&updated.current&&updated.stops)this.traffic?.record(actor.id,updated.route,updated.previous,updated.current,updated.stops);
    return {accepted:updated.accepted};
  }

  async location(actor: Actor, id: string) {
    const row = (await this.db.query(`SELECT t.state,t.route,l.captured_at AS last_updated_at,CASE WHEN l.received_at>clock_timestamp()-interval '30 seconds'
      AND t.arrival>clock_timestamp()-interval '4 hours' THEN
      jsonb_build_object('point',jsonb_build_array(l.lon,l.lat),'accuracy',l.accuracy,'capturedAt',l.captured_at) END AS position
      FROM managed_trips t LEFT JOIN managed_trip_location l ON l.trip_id=t.id
      JOIN managed_accounts owner ON owner.id=t.driver_id AND owner.state='active'
      WHERE t.id=$2 AND t.state='active' AND (t.driver_id=$1 OR EXISTS(
        SELECT 1 FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.passenger_id=$1 AND b.state='confirmed'))`,
    [actor.id,id])).rows[0];
    if (!row) throw missing();
    const traffic=this.traffic?.snapshot(id,row.route as RoadRoute)??null;
    return { position: row.position || null,lastUpdatedAt:row.last_updated_at ?? null,traffic };
  }

  private pickupPin(bookingId: string, bucket: number) {
    const digest = createHmac('sha256',this.pickupSecret).update('managed-pickup:' + bookingId + ':' + bucket).digest();
    return String(digest.readUInt32BE() % 1000000).padStart(6,'0');
  }

  async passengerPin(actor: Actor, id: string) {
    const booking = (await this.db.query<Booking>(`SELECT b.* FROM managed_trip_bookings b JOIN managed_trips t ON t.id=b.trip_id
      JOIN managed_accounts d ON d.id=t.driver_id AND d.state='active'
      WHERE b.id=$1 AND b.passenger_id=$2 AND b.state='confirmed' AND b.picked_up_at IS NULL
      AND t.state='active' AND t.arrival>clock_timestamp()-interval '4 hours'`, [id,actor.id])).rows[0];
    if (!booking) throw missing();
    if (booking.pickup_attempts>=5) throw blocked('Pickup verification is locked. Contact staff for help.');
    const bucket = Math.floor((await databaseTime(this.db)).getTime()/(5*minute));
    return { code:this.pickupPin(id,bucket), refreshAt:new Date((bucket+1)*5*minute) };
  }

  async recordPickup(actor: Actor, id: string, payload: unknown) {
    const { code } = z.object({ code:z.string().regex(/^\d{6}$/) }).strict().parse(payload);
    const outcome = await this.db.transaction(async tx => {
      const reference = (await tx.query<{ trip_id: string }>('SELECT trip_id FROM managed_trip_bookings WHERE id=$1',[id])).rows[0];
      if (!reference) throw missing();
      const trip = await this.trip(tx,reference.trip_id);
      const clock = await databaseTime(tx);
      if (trip.driver_id !== actor.id || trip.state !== 'active' || trip.arrival.getTime()+4*3600000 <= clock.getTime()) throw missing();
      const booking = (await tx.query<Booking>("SELECT * FROM managed_trip_bookings WHERE id=$1 AND state='confirmed' FOR UPDATE",[id])).rows[0];
      if (!booking) throw missing();
      if (booking.picked_up_at) return true;
      if (booking.pickup_attempts>=5) throw blocked('Pickup verification is locked. Contact staff for help.');
      const bucket = Math.floor((await databaseTime(tx)).getTime()/(5*minute));
      const valid = [bucket,bucket-1].some(item => timingSafeEqual(Buffer.from(code),Buffer.from(this.pickupPin(id,item))));
      if (valid) {
        const { rows:[occupancy] } = await tx.query<{ used:number }>(`SELECT COALESCE(sum(seats),0)::int AS used
          FROM managed_trip_bookings WHERE trip_id=$1 AND state='confirmed' AND picked_up_at IS NOT NULL`,[trip.id]);
        if (occupancy.used + booking.seats > trip.seats) throw blocked('Record a drop-off before picking up this passenger.');
        await tx.query('UPDATE managed_trip_bookings SET picked_up_at=clock_timestamp() WHERE id=$1',[id]);
        await tx.query('UPDATE managed_trips SET progress_mm=GREATEST(progress_mm,$2) WHERE id=$1',[trip.id,booking.segment_start_mm??0]);
        await managedEvent(tx,'ManagedPassengerPickedUp',trip.id,[booking.passenger_id]);
      }
      else await tx.query('UPDATE managed_trip_bookings SET pickup_attempts=pickup_attempts+1 WHERE id=$1',[id]);
      return valid;
    });
    if (!outcome) throw new DomainError(400,'PICKUP_CODE','Check the passenger’s pickup code and try again.');
    return { id };
  }

  private async checkOpen(tx: DatabaseQuery) {
    const policy = (await tx.query('SELECT open FROM managed_market_policy WHERE singleton FOR SHARE')).rows[0];
    if (!policy?.open) throw new DomainError(503,'MARKET_CLOSED','Real ride bookings are currently closed.');
  }
  private async recordFare(tx:DatabaseQuery,id:string,revision:number,actorId:string,amount:number) {
    await tx.query('INSERT INTO managed_fare_offers(booking_id,revision,actor_id,amount_minor) VALUES ($1,$2,$3,$4)',
      [id,revision,actorId,amount]);
  }
  private async confirmBooking(tx:DatabaseQuery,trip:Trip,booking:Booking,recipient:string) {
    await this.checkOverlap(tx,booking.passenger_id,trip.departure,trip.arrival);
    await tx.query("UPDATE managed_trip_bookings SET state='confirmed' WHERE id=$1",[booking.id]);
    await closeRideAlerts(tx,trip,booking);
    await managedEvent(tx,'ManagedBookingConfirmed',trip.id,[recipient]);
    if(trip.state==='active')await managedEvent(tx,'ManagedJourneyUpdated',trip.id,[trip.driver_id]);
    const alternatives=(await tx.query<{trip_id:string;driver_id:string}>(`UPDATE managed_trip_bookings b SET state='cancelled'
      FROM managed_trips t WHERE b.trip_id=t.id AND b.passenger_id=$1 AND b.state='pending' AND b.trip_id<>$2
      AND t.state IN ('published','active') AND ((b.request_group IS NOT NULL AND b.request_group=$5)
        OR (t.departure<$4::timestamptz+interval '10 minutes' AND t.arrival>$3::timestamptz-interval '10 minutes')) RETURNING b.trip_id,t.driver_id`,
    [booking.passenger_id,trip.id,trip.departure,trip.arrival,booking.request_group])).rows;
    for(const alternative of alternatives){
      await managedEvent(tx,'ManagedAlternativeCancelled',alternative.trip_id,[booking.passenger_id]);
      await managedEvent(tx,'ManagedBookingCancelled',alternative.trip_id,[alternative.driver_id]);
    }
  }
  private async trip(tx: DatabaseQuery, id: string) {
    const result = (await tx.query<Trip>('SELECT * FROM managed_trips WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!result) throw missing();
    return result;
  }
  private async point(tx: DatabaseQuery, id: string, until: Date): Promise<Point> {
    const row = (await tx.query<{ lon: number; lat: number }>(`SELECT lon,lat FROM meeting_points
      WHERE id=$1 AND (source='driver' OR (vetted_at<=clock_timestamp() AND approved_until>$2))`, [id,until])).rows[0];
    if (!row) throw blocked('A meeting point has expired or is unavailable.');
    return [row.lon,row.lat];
  }
  private async saveEndpoint(tx: DatabaseQuery, value: Endpoint, until: Date) {
    if (typeof value === 'string') {
      await this.point(tx,value,until);
      return value;
    }
    const id = randomUUID();
    await tx.query("INSERT INTO meeting_points(id,label,lon,lat,source) VALUES ($1,$2,$3,$4,'driver')", [id,value.label,...value.point]);
    return id;
  }
  private async validVehicle(tx: DatabaseQuery, actor: string, until: Date, seats: number) {
    const vehicle = (await tx.query<Vehicle>(`SELECT v.state,v.revision,v.seat_limit,v.valid_until,v.registration_region,a.driver_suspended
      FROM managed_driver_vehicles v JOIN managed_accounts a ON a.id=v.actor_id
      WHERE v.actor_id=$1 AND a.state='active'`, [actor])).rows[0];
    if(vehicle?.driver_suspended)throw blocked('Driver access has been suspended. Contact RideNSync support.');
    if (!vehicle || vehicle.seat_limit < seats || (vehicle.state !== 'pending' &&
      (vehicle.state !== 'approved' || !vehicle.valid_until || vehicle.valid_until <= until)))
      throw blocked('Submit current vehicle details that cover the requested seats and trip times.');
    return vehicle;
  }
  private async accessCommunity(tx: DatabaseQuery, actor: string, community: string | null) {
    if (community && !(await tx.query("SELECT 1 FROM memberships WHERE actor_id=$1 AND community_id=$2 AND status='approved'", [actor,community])).rows.length)
      throw missing();
  }
  private async bookable(tx: DatabaseQuery, trip: Trip, actor: string, seats: number, range:SeatRange) {
    await this.accessCommunity(tx,actor,trip.community_id);
    await this.accessCommunity(tx,trip.driver_id,trip.community_id);
    if (!pickupAhead(trip,range.pickup,trip.state==='active'?pathLength(trip.route.lines):0,await databaseTime(tx))) throw blocked('This pickup has already passed or the ride has closed. Search again.');
    if (!(await tx.query("SELECT 1 FROM managed_accounts WHERE id=$1 AND state='active'", [actor])).rows.length) throw forbidden();
    const vehicle = await this.validVehicle(tx,trip.driver_id,trip.arrival,trip.seats);
    if (vehicle.revision !== trip.verification_revision) throw blocked('Driver or vehicle verification changed.');
    await this.point(tx,trip.pickup_id,trip.arrival);
    await this.point(tx,trip.dropoff_id,trip.arrival);
    const {rows} = await tx.query<Segment & Row>(`${reservedSegments} WHERE b.trip_id=$1 AND b.state='confirmed'`,[trip.id]);
    if (availableSeats(trip.seats,rows,range.pickup,range.dropoff) < seats) throw blocked('There are not enough seats left for that part of the ride.');
  }
  private async checkOverlap(tx: DatabaseQuery, actor: string, start: Date, finish: Date, ignore: string | null = null) {
    if ((await tx.query(`SELECT 1 FROM managed_trips t WHERE t.state IN ('published','active')
      AND ($4::uuid IS NULL OR t.id<>$4) AND t.departure<$3::timestamptz+interval '10 minutes' AND t.arrival>$2::timestamptz-interval '10 minutes'
      AND (t.driver_id=$1 OR EXISTS (SELECT 1 FROM managed_trip_bookings b
           WHERE b.trip_id=t.id AND b.passenger_id=$1 AND b.state='confirmed')) LIMIT 1`, [actor,start,finish,ignore])).rows.length)
      throw blocked('This ride overlaps another journey on your account.');
  }
}
