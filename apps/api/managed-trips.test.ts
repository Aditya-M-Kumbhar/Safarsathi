import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Actor } from '../../packages/contracts/index.ts';
import type { RideMatch, RidePins } from '../../packages/contracts/managed.ts';
import type { Point, RoutingPort } from '../../packages/contracts/road.ts';
import { migrate, openDatabase, type Database } from './db.ts';
import { Market } from './market.ts';
import { DriverOperations } from './drivers.ts';
import { ManagedTrips } from './managed-trips.ts';
import { SafetyOperations } from './safety.ts';
import { RideInteractions } from './ride-interactions.ts';
import { SafetyEvidence } from './safety-evidence.ts';
import { dispatchNotifications, notifications } from '../worker/notifications.ts';

let db: Database;
let market: Market;
let drivers: DriverOperations;
let trips: ManagedTrips;
const crew = Array.from({ length: 106 }, (_,i): Actor => ({ id:randomUUID(), name:'Synthetic account ' + i, verified:false }));
const [owner,reviewerBase,opsBase,rider,outsider] = crew;
const reviewer: Actor = { ...reviewerBase,assurance:'aal2' };
const ops: Actor = { ...opsBase,assurance:'aal2' };
const future = (hours: number) => new Date(Date.now()+hours*3600000).toISOString();
const expiry = future(720).slice(0,10);
let roadCalls = 0;
const router: RoutingPort = { async route(points) { roadCalls++; return { metres:3000,seconds:780,legs:[{ metres:3000,seconds:780 }],lines:[points] }; } };
const roles = async (actor: Actor, role: string) => db.query('INSERT INTO platform_roles(account_id,role) VALUES ($1,$2)',[actor.id,role]);
before(async () => {
  db = await openDatabase(process.env.DATABASE_URL || undefined);
  await migrate(db);
  market = new Market(db,'fixture-key');
  drivers = new DriverOperations(db);
  trips = new ManagedTrips(db,market,() => router,'synthetic-pickup-key');
  await db.query('INSERT INTO people(id,name) SELECT id,name FROM jsonb_to_recordset($1::jsonb) AS p(id uuid,name text)',[JSON.stringify(crew)]);
  await db.query('INSERT INTO managed_accounts(id) SELECT unnest($1::uuid[])',[crew.map(person => person.id)]);
  await roles(reviewer,'vehicle_reviewer');
  await roles(ops,'operations_admin');
});
after(async () => { if (db) await db.close(); });

test('in-progress rides accept pickups ahead, cancel alternatives atomically and delete ended chats',async t=>{
  const people=Array.from({length:6},(_,i):Actor=>({id:randomUUID(),name:'Synthetic active ride '+i,verified:false}));
  const [driver,otherDriver,passenger,racer,late,declined]=people;
  await db.query('INSERT INTO people(id,name) SELECT id,name FROM jsonb_to_recordset($1::jsonb) AS p(id uuid,name text)',[JSON.stringify(people)]);
  await db.query('INSERT INTO managed_accounts(id) SELECT unnest($1::uuid[])',[people.map(person=>person.id)]);
  const route:RoutingPort={async route(points){return {metres:120000,seconds:18000,legs:[],lines:[points]};}};
  const journeys=new ManagedTrips(db,market,()=>route,'synthetic-active-key');
  const cmd=<T>(actor:Actor,action:string,payload:unknown)=>market.mutate(actor,randomUUID(),'managed/'+action,payload,tx=>journeys.command(tx,actor,action,payload)) as Promise<T>;
  for(const [index,actor] of [driver,otherDriver].entries())await db.transaction(tx=>drivers.submit(tx,actor,{vehicle:'Synthetic on-route car',plate:'ACTIVE'+index,seats:4}));
  const policy={open:true,reference:'Synthetic active booking test'};
  await db.transaction(tx=>drivers.availability(tx,ops,policy));
  t.after(async()=>{await db.transaction(tx=>drivers.availability(tx,ops,{...policy,open:false}));});
  const start:Point=[73.8,18.53],middle:Point=[74.52,18.53],end:Point=[75,18.53];
  const details={pickup:{label:'Original origin',point:start},dropoff:{label:'Original destination',point:end},seats:4,community:null,country:'in'};
  const active=await journeys.publish(driver,randomUUID(),{...details,departure:future(1)});
  const alternative=await journeys.publish(otherDriver,randomUUID(),{...details,departure:future(8)});
  t.after(async()=>{await db.query("UPDATE managed_trips SET state='cancelled' WHERE id=ANY($1::uuid[]) AND state IN ('published','active')",[[active.id,alternative.id]]);});
  await db.query("INSERT INTO billing_upi_orders(order_id,account_id,payment_id,paid_at,period_start,period_end) VALUES ($1,$2,$3,clock_timestamp(),clock_timestamp()-interval '1 day',clock_timestamp()+interval '39 days')",['order_'+driver.id,driver.id,'pay_'+driver.id]);
  for(const account of [passenger]){
    const subscription='sub_'+randomUUID().replaceAll('-','');
    await db.query("INSERT INTO billing_subscriptions(provider_id,account_id,plan_id,state) VALUES ($1,$2,'plan_fixture','active')",[subscription,account.id]);
    await db.query("INSERT INTO billing_payments(payment_id,invoice_id,provider_id,amount_minor,currency,period_start,period_end,paid_at) VALUES ($1,$2,$3,3000,'INR',clock_timestamp()-interval '1 day',clock_timestamp()+interval '29 days',clock_timestamp())",['pay_'+subscription,'inv_'+subscription,subscription]);
  }
  const started=await cmd<{sharingId:string}>(driver,'start',active);
  await db.query("UPDATE managed_trips SET departure=clock_timestamp()-interval '2 hours 15 minutes',arrival=clock_timestamp()+interval '2 hours 45 minutes' WHERE id=$1",[active.id]);
  const pins={pickup:middle,dropoff:end},date=new Date(Date.now()+45*60000).toISOString().slice(0,10);
  const found=await journeys.search(passenger,{date,timeZone:'UTC',seats:1,pins,country:'in'});
  assert.ok(!Array.isArray(found));
  const match=found.rides.find(ride=>ride.id===active.id);
  assert.equal(match?.state,'active');
  assert.ok(match&&'driver_member' in match&&match.driver_member===true);
  await db.query('UPDATE billing_upi_orders SET refunded=true WHERE account_id=$1',[driver.id]);
  const refunded=await journeys.search(passenger,{date,timeZone:'UTC',seats:1,pins,country:'in'});
  assert.ok(!Array.isArray(refunded));
  const refundedRide=refunded.rides.find(ride=>ride.id===active.id);
  assert.ok(refundedRide&&'driver_member' in refundedRide&&refundedRide.driver_member===false);
  await db.query('UPDATE billing_upi_orders SET refunded=false WHERE account_id=$1',[driver.id]);
  assert.ok(match&&'match' in match&&match.match.estimatedPickup&&Date.parse(match.match.estimatedPickup)>Date.now());
  await assert.rejects(cmd(passenger,'request',{id:active.id,seats:1,pins:{pickup:start,dropoff:end}}),{status:409});
  const plan=await journeys.meetingPlan(passenger,active.id,{requested:pins,seats:1});
  const request=await cmd<{id:string}>(passenger,'request',{id:active.id,seats:1,meetingPlan:plan.token,journeyDate:date});
  const other=await cmd<{id:string}>(passenger,'request',{id:alternative.id,seats:1,pins,journeyDate:date});
  await cmd(driver,'accept',request);
  await assert.rejects(cmd(otherDriver,'accept',other),{status:409});
  assert.equal((await journeys.view(passenger,alternative.id)).bookings[0].state,'cancelled');
  assert.equal((await journeys.view(driver,active.id)).bookings.find(item=>item.id===request.id)?.passenger_member,true);
  assert.equal((await journeys.view(driver,active.id)).itinerary?.stops[0].label,'Original origin');
  assert.equal((await journeys.view(driver,active.id)).itinerary?.stops.at(-1)?.label,'Original destination');
  assert.ok((await journeys.view(driver,active.id)).itinerary?.stops.some(stop=>stop.actions.some(action=>action.bookingId===request.id&&action.kind==='pickup')));
  const raceRequests=await Promise.all([active, alternative].map(trip=>cmd<{id:string}>(racer,'request',{id:trip.id,seats:1,pins,journeyDate:date})));
  const winners=await Promise.allSettled([cmd(driver,'accept',raceRequests[0]),cmd(otherDriver,'accept',raceRequests[1])]);
  assert.equal(winners.filter(result=>result.status==='fulfilled').length,1);
  const decline=await cmd<{id:string}>(declined,'request',{id:active.id,seats:1,pins,journeyDate:date});
  await cmd(driver,'decline',decline);
  const lateBooking=await cmd<{id:string}>(late,'request',{id:active.id,seats:1,pins,journeyDate:date});
  await journeys.updateLocation(driver,active.id,{sharingId:started.sharingId,point:[74.8,18.53],accuracy:15,capturedAt:new Date().toISOString()});
  await assert.rejects(cmd(driver,'accept',lateBooking),{status:409});
  const afterPass=await journeys.search(late,{date,timeZone:'UTC',seats:1,pins,country:'in'});
  assert.ok(!Array.isArray(afterPass));assert.ok(!afterPass.rides.some(ride=>ride.id===active.id));
  const chat=new RideInteractions(db);
  await chat.send(passenger,active.id,randomUUID(),{message:'Synthetic pickup details'});
  await cmd(driver,'finish',active);
  assert.equal((await db.query('SELECT 1 FROM managed_chat_messages WHERE trip_id=$1',[active.id])).rows.length,0);
  assert.equal((await journeys.view(passenger,active.id)).state,'completed');
  assert.equal((await journeys.view(late,active.id)).bookings[0].state,'declined');
  assert.ok(!(await notifications(db,driver.id)).some(item=>item.kind==='ManagedRideChatMessage'&&item.target_id===active.id));
  await dispatchNotifications(db,200);
  assert.ok((await notifications(db,driver.id)).some(item=>item.kind==='ManagedActiveSeatRequested'&&item.target_id===active.id));
  assert.ok((await notifications(db,driver.id)).some(item=>item.kind==='ManagedJourneyUpdated'&&item.target_id===active.id));
  assert.ok((await notifications(db,passenger.id)).some(item=>item.kind==='ManagedAlternativeCancelled'&&item.target_id===alternative.id));
  assert.ok((await notifications(db,declined.id)).some(item=>item.kind==='ManagedBookingDeclined'&&item.target_id===active.id));
  await cmd(otherDriver,'cancel-trip',alternative);
});

test('a pending driver sets a local per-seat price and each passenger negotiates independently', async t => {
  const driver=crew[103], passengers=crew.slice(10,15);
  const cmd=<T>(actor:Actor,action:string,payload:unknown) =>
    market.mutate(actor,randomUUID(),'managed/'+action,payload,tx=>trips.command(tx,actor,action,payload)) as Promise<T>;
  const vehicle={vehicle:'Synthetic four-seat car',plate:'MH12FARE99',seats:4};
  await market.mutate(driver,randomUUID(),'managed/submit-vehicle',vehicle,tx=>drivers.submit(tx,driver,vehicle));
  const approval={open:true,reference:'Synthetic cost-sharing policy'};
  await market.mutate(ops,randomUUID(),'managed/availability',approval,tx=>drivers.availability(tx,ops,approval));
  const publish={pickup:{label:'Synthetic pickup',point:[73.8,18.54]},dropoff:{label:'Synthetic drop-off',point:[73.86,18.54]},
    departure:future(12),seats:4,community:null,country:'in',contribution:{currency:'INR',seatMinor:5000}};
  await assert.rejects(trips.publish(driver,randomUUID(),{...publish,contribution:{...publish.contribution,currency:'USD'}}),{status:409});
  const trip=await trips.publish(driver,randomUUID(),publish);
  assert.equal((await trips.view(driver,trip.id)).verification,'pending');
  t.after(async ()=>{
    const state=(await trips.view(driver,trip.id)).state;
    if (state==='published') await cmd(driver,'cancel-trip',trip);
    if (state==='active') await cmd(driver,'finish',trip);
    const closed={...approval,open:false};
    await market.mutate(ops,randomUUID(),'managed/availability',closed,tx=>drivers.availability(tx,ops,closed));
  });
  await assert.rejects(cmd(passengers[0],'request',{id:trip.id,seats:1}),{status:409});
  const bids=await Promise.all(passengers.map((person,index)=>cmd<{id:string}>(person,'request',{
    id:trip.id,seats:1,fareMinor:[6000,3000,5000,5000,4200][index],
  })));
  await assert.rejects(cmd(outsider,'counter-fare',{id:bids[0].id,revision:1,fareMinor:4500}),{status:404});
  await cmd(driver,'counter-fare',{id:bids[0].id,revision:1,fareMinor:6500});
  await assert.rejects(cmd(passengers[0],'accept-fare',{id:bids[0].id,revision:1}),{status:409});
  await cmd(passengers[0],'counter-fare',{id:bids[0].id,revision:2,fareMinor:6200});
  await cmd(driver,'counter-fare',{id:bids[0].id,revision:3,fareMinor:6300});
  await cmd(passengers[0],'accept-fare',{id:bids[0].id,revision:4});
  await assert.rejects(cmd(driver,'counter-fare',{id:bids[0].id,revision:4,fareMinor:4600}),{status:409});
  const cancelled=await cmd<{id:string}>(crew[15],'request',{id:trip.id,seats:1,fareMinor:5500});
  await cmd(crew[15],'cancel-booking',cancelled);
  const declined=await cmd<{id:string}>(crew[16],'request',{id:trip.id,seats:1,fareMinor:5600});
  await cmd(driver,'decline',declined);
  for (const bid of bids.slice(1,4)) await cmd(driver,'accept-fare',{id:bid.id,revision:1});
  const view=await trips.view(driver,trip.id);
  assert.deepEqual(view.bookings.filter(booking=>booking.state==='confirmed').map(booking=>booking.fare_minor).sort(),
    [3000,5000,5000,6300]);
  assert.equal((await trips.view(passengers[0],trip.id)).bookings.length,1);
  assert.equal((await trips.view(outsider,trip.id)).bookings.length,0);
  await cmd(driver,'start',trip);
  const startedView=await trips.view(driver,trip.id);
  assert.equal(startedView.state,'active');
  await assert.rejects(cmd(driver,'start',trip),{status:409});
  assert.equal(startedView.itinerary?.stops.length,2);
  assert.equal(startedView.itinerary?.stops[0].actions.length,4);
  assert.equal((await trips.view(passengers[0],trip.id)).itinerary,undefined);
  assert.equal((await trips.view(passengers[4],trip.id)).bookings[0].state,'declined');
  await dispatchNotifications(db,200);
  for (const passenger of passengers.slice(0,4)) assert.equal((await notifications(db,passenger.id)).filter(event=>event.kind==='ManagedTripStarted' && event.target_id===trip.id).length,1);
  assert.ok((await notifications(db,passengers[4].id)).some(event=>event.kind==='ManagedBookingDeclined' && event.target_id===trip.id));
  assert.ok(!(await notifications(db,outsider.id)).some(event=>event.kind==='ManagedTripStarted' && event.target_id===trip.id));
  const driverUpdates=await notifications(db,driver.id);
  assert.ok(driverUpdates.some(event=>event.kind==='ManagedSeatRequested' && event.target_id===trip.id));
  assert.ok(driverUpdates.some(event=>event.kind==='ManagedBookingConfirmed' && event.target_id===trip.id));
  assert.ok(driverUpdates.some(event=>event.kind==='ManagedFareOffered' && event.target_id===trip.id));
  assert.ok(driverUpdates.some(event=>event.kind==='ManagedBookingCancelled' && event.target_id===trip.id));
  assert.equal((await notifications(db,passengers[0].id)).filter(event=>event.kind==='ManagedFareOffered' && event.target_id===trip.id).length,2);
  assert.ok((await notifications(db,crew[16].id)).some(event=>event.kind==='ManagedBookingDeclined' && event.target_id===trip.id));
  assert.ok(!(await notifications(db,passengers[1].id)).some(event=>event.kind==='ManagedFareOffered' && event.target_id===trip.id));
  await cmd(passengers[0],'cancel-booking',bids[0]);
  const updated=await trips.view(driver,trip.id);
  assert.notEqual(updated.itinerary?.version,startedView.itinerary?.version);
  assert.equal(updated.itinerary?.stops[0].actions.length,3);
  await dispatchNotifications(db,200);
  assert.ok((await notifications(db,driver.id)).some(event=>event.kind==='ManagedBookingCancelled' && event.target_id===trip.id));
  await cmd(driver,'finish',trip);
  await dispatchNotifications(db,200);
  assert.ok((await notifications(db,passengers[1].id)).some(event=>event.kind==='ManagedTripCompleted' && event.target_id===trip.id));
});

test('long routes match intermediate cities in order and use the requested pickup date', async t => {
  const [usDriver,indiaDriver] = [crew[5],crew[6]];
  const vehicle = { vehicle:'Synthetic touring car',plate:'A-1234',seats:2 };
  for (const [driver,registrationRegion] of [[usDriver,'US-CA'],[indiaDriver,'IN-MH']] as const) {
    const details = { ...vehicle,registrationRegion };
    await market.mutate(driver,randomUUID(),'managed/submit-vehicle',details,tx => drivers.submit(tx,driver,details));
  }
  const day = new Date(Date.now()+4*86400000).toISOString().slice(0,10);
  const departure = day+'T06:00:00Z';
  const sanFrancisco: Point = [-122.42,37.77], phoenix: Point = [-112.07,33.45], dallas: Point = [-96.8,32.78];
  const eureka: Point = [-124.16,40.8];
  const chicago: Point = [-87.63,41.88], pune: Point = [73.85,18.52], indore: Point = [75.85,22.72], delhi: Point = [77.21,28.61];
  const longTrips = new ManagedTrips(db,market,() => ({ async route(points) {
    const us = points[0][0]<0;
    const lines = points[0][0]===sanFrancisco[0] ? [sanFrancisco,phoenix,dallas,chicago]
      : points[0][0]===eureka[0] ? [eureka,sanFrancisco,phoenix,dallas,chicago]
      : points[0][0]===pune[0] ? [pune,indore,delhi] : points;
    return { metres:us ? 4200000 : 1450000,seconds:us ? 144000 : 82800,legs:[],
      lines:[lines] };
  } }), 'synthetic-worldwide-key');
  const policy = { open:true,reference:'Synthetic worldwide route test' };
  await market.mutate(ops,randomUUID(),'managed/availability',policy,tx => drivers.availability(tx,ops,policy));
  t.after(async () => {
    for (const driver of [usDriver,indiaDriver])
      await db.query("UPDATE managed_trips SET state='cancelled' WHERE driver_id=$1",[driver.id]);
    const closed = { ...policy,open:false };
    await market.mutate(ops,randomUUID(),'managed/availability',closed,tx => drivers.availability(tx,ops,closed));
  });
  const publish = (driver:Actor,from:string,to:string,origin:Point,destination:Point) => longTrips.publish(driver,randomUUID(),{
    pickup:{label:from,point:origin},dropoff:{label:to,point:destination},departure,seats:2,community:null,
  });
  const us = await publish(usDriver,'San Francisco','Chicago',sanFrancisco,chicago);
  const india = await publish(indiaDriver,'Pune','Delhi',pune,delhi);
  for (const [country,expected] of [['in',india.id],['us',us.id]] as const) {
    const result=await longTrips.search(outsider,{date:day,timeZone:'UTC',seats:1,country});
    assert.ok(!Array.isArray(result));
    assert.deepEqual(result.rides.map(ride=>ride.id),[expected]);
  }
  // A late-night search must surface the next day's match without treating it as a same-day ride.
  const previousDay=new Date(Date.parse(day+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const nearPins:RidePins={pickup:[indore[0]+0.001,indore[1]],dropoff:[delhi[0],delhi[1]-0.001]};
  const lateSearch=await longTrips.search(outsider,{date:previousDay,timeZone:'Asia/Kolkata',seats:2,country:'in',pins:nearPins});
  assert.ok(!Array.isArray(lateSearch));
  assert.deepEqual(lateSearch.rides,[]);
  assert.deepEqual(lateSearch.nextRides?.map(ride=>ride.id),[india.id]);
  const laterDay=new Date(Date.parse(day+'T00:00:00Z')+2*86400000).toISOString().slice(0,10);
  const earlierMatch=await longTrips.search(outsider,{date:laterDay,timeZone:'Asia/Kolkata',seats:2,country:'in',pins:nearPins});
  assert.ok(!Array.isArray(earlierMatch));
  assert.deepEqual(earlierMatch.rides,[]);
  assert.deepEqual(earlierMatch.alternativeRides.map(ride=>ride.id),[india.id]);
  const insufficient=await longTrips.search(outsider,{date:previousDay,timeZone:'Asia/Kolkata',seats:3,country:'in',pins:nearPins});
  assert.ok(!Array.isArray(insufficient));
  assert.deepEqual(insufficient.nextRides,[]);
  const search = async (timeZone:string,pickup:Point,dropoff:Point) => {
    const result = await longTrips.search(outsider,{ date:day,timeZone,seats:1,pins:{pickup,dropoff} });
    assert.ok(!Array.isArray(result));
    return result.rides;
  };
  const usMatches = await search('America/Los_Angeles',phoenix,chicago);
  assert.deepEqual(usMatches.map(ride => ride.id),[us.id]);
  assert.ok('match' in usMatches[0] && usMatches[0].match.sharedMetres>2147483);
  assert.deepEqual(await search('America/Los_Angeles',chicago,phoenix),[]);
  assert.deepEqual((await search('Asia/Kolkata',indore,delhi)).map(ride => ride.id),[india.id]);
  assert.deepEqual(await search('Asia/Kolkata',indore,chicago),[]);
  const partial = await search('UTC',eureka,chicago);
  assert.deepEqual(partial.map(ride => ride.id),[us.id]);
  assert.ok('match' in partial[0]);
  assert.ok((partial[0].match.coveragePercent || 0) >= 80);
  assert.ok(partial[0].match.pickupDistance>300000);
  const alternative = { id:us.id,seats:1,pins:{ pickup:partial[0].match.pickup,dropoff:partial[0].match.dropoff } };
  await market.mutate(rider,randomUUID(),'managed/request',alternative,tx => longTrips.command(tx,rider,'request',alternative));
  const payload = { id:us.id,seats:1,pins:{pickup:phoenix,dropoff:chicago} };
  await market.mutate(outsider,randomUUID(),'managed/request',payload,tx => longTrips.command(tx,outsider,'request',payload));
  const booking = (await db.query<{segment_end_mm:number}>('SELECT segment_end_mm FROM managed_trip_bookings WHERE trip_id=$1 AND passenger_id=$2',
    [us.id,outsider.id])).rows[0];
  assert.ok(booking.segment_end_mm>2147483647);
});

test('adjacent segments share a seat while overlapping confirmations and out-of-order pickup cannot overbook it', async t => {
  const driver = crew.at(-1)!;
  const command = <T>(actor:Actor, action:string, payload:unknown) =>
    market.mutate(actor,randomUUID(),'managed/' + action,payload,tx => trips.command(tx,actor,action,payload)) as Promise<T>;
  const vehicle = { vehicle:'Synthetic segment car',plate:'MH12SEG10',seats:1 };
  await market.mutate(driver,randomUUID(),'managed/submit-vehicle',vehicle,tx => drivers.submit(tx,driver,vehicle));
  const launch = { open:true,reference:'Synthetic segment-capacity test' };
  await market.mutate(ops,randomUUID(),'managed/availability',launch,tx => drivers.availability(tx,ops,launch));
  t.after(async () => {
    const pause = { ...launch,open:false };
    await market.mutate(ops,randomUUID(),'managed/availability',pause,tx => drivers.availability(tx,ops,pause));
    await dispatchNotifications(db,130);
  });
  const start = [73.80,18.54], middle = [73.83,18.54], end = [73.86,18.54];
  const departure = new Date(Date.now()+86400000).toISOString().slice(0,10)+'T06:00:00Z';
  const trip = await trips.publish(driver,randomUUID(),{ pickup:{label:'Synthetic start',point:start},
    dropoff:{label:'Synthetic end',point:end},departure,seats:1,community:null });
  const first = { pickup:start,dropoff:middle };
  const second = { pickup:middle,dropoff:end };
  const makeRequest = (actor:Actor,pins:object) => command<{ id:string }>(actor,'request',{ id:trip.id,seats:1,pins });
  const candidates = await Promise.all(crew.slice(5,104).map(async (actor,index) => {
    const leg = index % 2;
    return { actor,leg,booking:await makeRequest(actor,leg === 0 ? first : second) };
  }));
  const overlap = await makeRequest(outsider,{ pickup:start,dropoff:end });
  const started = performance.now();
  const settled = await Promise.allSettled(candidates.map(({booking}) => command(driver,'accept',booking)));
  const durationMs = Math.round(performance.now()-started);
  const accepted = candidates.filter((_,index) => settled[index].status==='fulfilled').sort((a,b) => a.leg-b.leg);
  assert.deepEqual(accepted.map(result => result.leg),[0,1]);
  assert.ok(settled.every(result => result.status==='fulfilled' || result.reason.status===409));
  await assert.rejects(command(driver,'accept',overlap),{ status:409 });
  console.log(JSON.stringify({scenario:'segment-confirmation-contention',attempts:candidates.length,
    accepted:accepted.length,durationMs,engine:process.env.DATABASE_URL ? 'network PostgreSQL' : 'embedded PostgreSQL (PGlite)'}));

  const [firstRider,secondRider] = accepted;
  await command(secondRider.actor,'cancel-booking',secondRider.booking);
  const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata'}).format(new Date(departure));
  const afterMidpoint = await trips.search(outsider,{ date,seats:1,pins:second });
  const beforeMidpoint = await trips.search(outsider,{ date,seats:1,pins:first });
  const wholeTrip = await trips.search(outsider,{ date,seats:1 });
  assert.ok(!Array.isArray(afterMidpoint) && afterMidpoint.rides.some(ride => ride.id===trip.id));
  assert.ok(!Array.isArray(beforeMidpoint) && !beforeMidpoint.rides.some(ride => ride.id===trip.id));
  assert.ok(!Array.isArray(wholeTrip) && !wholeTrip.rides.some(ride => ride.id===trip.id));
  const replacement = candidates.find(item => item.leg===1 && item.booking.id!==secondRider.booking.id)!;
  await command(driver,'accept',replacement.booking);
  await db.query("UPDATE managed_trips SET departure=clock_timestamp()-interval '1 minute',arrival=clock_timestamp()+interval '15 minutes' WHERE id=$1",[trip.id]);
  await command(driver,'start',trip);
  const grouped=(await trips.view(driver,trip.id)).itinerary;
  assert.equal(grouped?.stops.length,3);
  assert.deepEqual(grouped?.stops[1].actions.map(action=>action.kind),['dropoff','pickup']);
  await assert.rejects(command(driver,'drop-off',firstRider.booking),{ status:409 });
  const { code:firstCode } = await trips.passengerPin(firstRider.actor,firstRider.booking.id);
  const { code:secondCode } = await trips.passengerPin(replacement.actor,replacement.booking.id);
  await trips.recordPickup(driver,firstRider.booking.id,{ code:firstCode });
  await assert.rejects(command(firstRider.actor,'cancel-booking',firstRider.booking),{status:409});
  await assert.rejects(trips.recordPickup(driver,replacement.booking.id,{ code:secondCode }),{ status:409 });
  await assert.rejects(command(outsider,'drop-off',firstRider.booking),{ status:404 });
  await command(driver,'drop-off',firstRider.booking);
  const midpoint=(await trips.view(driver,trip.id)).itinerary?.stops[1];
  assert.equal(midpoint?.completed,false);
  assert.equal(midpoint?.actions.find(action=>action.kind==='dropoff')?.completed,true);
  await assert.rejects(trips.location(firstRider.actor,trip.id),{ status:404 });
  await trips.recordPickup(driver,replacement.booking.id,{ code:secondCode });
  await command(driver,'finish',trip);
  const completed = await trips.view(driver,trip.id);
  assert.equal(completed.bookings.filter(booking => booking.state==='completed' && booking.dropped_off_at).length,2);
  await dispatchNotifications(db,200);
  const firstUpdates=await notifications(db,firstRider.actor.id);
  assert.ok(firstUpdates.some(event=>event.kind==='ManagedPassengerPickedUp'&&event.target_id===trip.id));
  assert.ok(firstUpdates.some(event=>event.kind==='ManagedPassengerDroppedOff'&&event.target_id===trip.id));
  const link='/trip/'+trip.id;
  assert.equal(await trips.resumeAfterSignIn(reviewerBase,link),'/find?notice=ride-unavailable');
  assert.equal(await trips.resumeAfterSignIn(driver,link),link);
  assert.equal(await trips.resumeAfterSignIn(firstRider.actor,link),link);
  assert.equal(await trips.resumeAfterSignIn(reviewerBase,'/trip/invalid'),'/find?notice=ride-unavailable');
  assert.equal(await trips.resumeAfterSignIn(reviewerBase,'/profile'),'/profile');
});

test('managed driver review, publication, concurrent bookings and private tracking work together', async () => {
  const cmd = <T>(actor: Actor, action: string, payload: unknown, perform: Parameters<Market['mutate']>[4]) =>
    market.mutate(actor,randomUUID(),'managed/' + action,payload,perform) as Promise<T>;
  const vehicle = { vehicle:'Synthetic blue car',plate:'MH12TEST01',seats:1,vehicleType:'car' };
  const application = await cmd<{ id:string }>(owner,'submit-vehicle',vehicle,tx => drivers.submit(tx,owner,vehicle));
  assert.equal((await drivers.vehicle(owner.id))?.state,'pending');
  assert.equal((await drivers.vehicle(owner.id))?.vehicle_type,'car');
  await assert.rejects(drivers.queue(reviewerBase),{ status:403 });
  const decision = { id:application.id,revision:1,decision:'approved',evidence:'Synthetic paper check',licence:expiry,registration:expiry,insurance:expiry };
  await assert.rejects(cmd(reviewerBase,'review-vehicle',decision,tx => drivers.review(tx,reviewerBase,decision)),{ status:403 });
  await cmd(reviewer,'review-vehicle',decision,tx => drivers.review(tx,{...reviewer,owner:true},decision));
  assert.equal((await drivers.vehicle(owner.id))?.state,'approved');
  await assert.rejects(cmd(reviewer,'review-vehicle',decision,tx => drivers.review(tx,{...reviewer,owner:true},decision)),{ status:409 });
  const launch = { open:true,reference:'Synthetic approved pilot scope' };
  const picked = { pickup:{ label:'Synthetic pickup',point:[73.83,18.53] },
    dropoff:{ label:'Synthetic destination',point:[73.85,18.54] },departure:future(3),seats:1,community:null };
  const secondVehicle = { ...vehicle,plate:'MH12TEST02' };
  await cmd(rider,'submit-vehicle',secondVehicle,tx => drivers.submit(tx,rider,secondVehicle));
  await assert.rejects(trips.publish(rider,randomUUID(),picked),{ status:503 });
  await cmd(ops,'availability',launch,tx => drivers.availability(tx,ops,launch));
  const pendingTrip = await trips.publish(rider,randomUUID(),picked);
  assert.equal((await trips.view(outsider,pendingTrip.id)).verification,'pending');
  assert.equal((await trips.view(outsider,pendingTrip.id)).plate,undefined);
  const nearby = await trips.search(outsider,{ pickup:{ label:'Nearby',point:[73.831,18.531] },dropoff:picked.dropoff,start:future(2),seats:1 });
  assert.ok(Array.isArray(nearby));
  assert.equal(nearby[0].id,pendingTrip.id);
  assert.deepEqual(await trips.points(),[]);
  const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata'}).format(new Date(picked.departure));
  const nextDate = new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  await trips.saveContact(rider,{ phone:'+919999000001' });
  await trips.saveContact(outsider,{ phone:'+919999000002' });
  const daySearch = await trips.search(outsider,{ date,seats:1 });
  assert.ok(!Array.isArray(daySearch));
  assert.deepEqual(daySearch.rides.map(ride => ride.id),[pendingTrip.id]);
  const anotherDay = await trips.search(outsider,{ date:nextDate,seats:1 });
  assert.ok(!Array.isArray(anotherDay));
  assert.equal(anotherDay.rides.length,0);
  const pins = { pickup:[73.834,18.532],dropoff:[73.846,18.538] };
  const matched = await trips.search(outsider,{ date,seats:1,pins });
  assert.ok(!Array.isArray(matched));
  assert.equal(matched.rides[0].id,pendingTrip.id);
  const reverse = await trips.search(outsider,{ date,seats:1,pins:{ pickup:pins.dropoff,dropoff:pins.pickup } });
  assert.ok(!Array.isArray(reverse));
  assert.equal(reverse.rides.length,0);
  const plan=await trips.meetingPlan(outsider,pendingTrip.id,{requested:pins,seats:1});
  assert.ok(plan.match.pickupWalk && plan.match.dropoffWalk);
  assert.deepEqual(plan.match.requestedPins,pins);
  const pendingBooking = { id:pendingTrip.id,seats:1,meetingPlan:plan.token };
  const invalidPlan={...pendingBooking,meetingPlan:plan.token+'invalid'};
  await assert.rejects(cmd(outsider,'request',invalidPlan,tx=>trips.command(tx,outsider,'request',invalidPlan)),{status:409});
  await assert.rejects(cmd(crew[5],'request',pendingBooking,tx=>trips.command(tx,crew[5],'request',pendingBooking)),{status:409});
  const requested = await cmd<{ id:string }>(outsider,'request',pendingBooking,tx => trips.command(tx,outsider,'request',pendingBooking));
  assert.equal((await trips.view(outsider,pendingTrip.id)).driver_phone,undefined);
  assert.equal((await trips.view(rider,pendingTrip.id)).bookings[0].passenger_phone,null);
  assert.ok((await trips.view(rider,pendingTrip.id)).bookings[0].meeting_segment);
  assert.equal(((await trips.view(rider,pendingTrip.id)).bookings[0].meeting_segment as RideMatch).requestedPins,undefined);
  await cmd(rider,'accept',requested,tx => trips.command(tx,rider,'accept',requested));
  const confirmedPlan=(await trips.view(outsider,pendingTrip.id)).bookings[0].meeting_segment as RideMatch;
  assert.deepEqual(confirmedPlan.pickup,plan.match.pickup);
  assert.deepEqual(confirmedPlan.dropoff,plan.match.dropoff);
  assert.deepEqual(confirmedPlan.requestedPins,pins);
  assert.equal((await trips.view(outsider,pendingTrip.id)).driver_phone,'+919999000001');
  assert.equal((await trips.view(rider,pendingTrip.id)).bookings[0].passenger_phone,'+919999000002');
  assert.equal((await trips.view(crew[5],pendingTrip.id)).driver_phone,undefined);
  await trips.saveContact(outsider,{ phone:null });
  assert.equal((await trips.view(rider,pendingTrip.id)).bookings[0].passenger_phone,null);
  const reviewLater = { ...decision,id:rider.id };
  await cmd(reviewer,'review-vehicle',reviewLater,tx => drivers.review(tx,{...reviewer,owner:true},reviewLater));
  assert.equal((await trips.view(outsider,pendingTrip.id)).verification,'approved');
  assert.equal((await trips.view(outsider,pendingTrip.id)).plate,secondVehicle.plate);
  const rejectLater = { id:rider.id,revision:2,decision:'revoked',reason:'Synthetic later revocation' };
  await cmd(reviewer,'review-vehicle',rejectLater,tx => drivers.review(tx,{...reviewer,owner:true},rejectLater));
  assert.equal((await trips.view(outsider,pendingTrip.id)).state,'cancelled');
  assert.equal((await trips.view(outsider,pendingTrip.id)).driver_phone,undefined);
  const pause = { ...launch,open:false };
  await cmd(ops,'availability',pause,tx => drivers.availability(tx,ops,pause));
  const stops = await Promise.all([[73.83,18.53],[73.85,18.54]].map((point,index) => {
    const value = { point,label:'Synthetic meeting point ' + index,evidence:'Synthetic field review',expiry };
    return cmd<{ id:string }>(ops,'add-point',value,tx => drivers.addPoint(tx,ops,value));
  }));
  const departure = future(2);
  const payload = { pickup:stops[0].id,dropoff:stops[1].id,departure,seats:1,community:null };
  await assert.rejects(trips.publish(owner,randomUUID(),payload),{ status:503 });
  const safety = new SafetyOperations(db);
  await safety.setAvailability(ops,{ open:true,reason:'Synthetic supervised test intake' });
  await cmd(ops,'availability',launch,tx => drivers.availability(tx,ops,launch));
  await safety.setAvailability(ops,{ open:false,reason:'Synthetic safety closure' });
  await safety.setAvailability(ops,{ open:true,reason:'Synthetic safety resumption' });
  assert.equal((await drivers.settings(ops)).open,true);
  await assert.rejects(trips.publish(rider,randomUUID(),payload),{ status:409 });
  const key = randomUUID();
  const previousRoadCalls = roadCalls;
  const trip = await trips.publish(owner,key,payload);
  assert.deepEqual(await trips.publish(owner,key,payload),trip);
  assert.equal(roadCalls,previousRoadCalls+1);
  const found = await trips.search(rider,{ pickup:payload.pickup,dropoff:payload.dropoff,start:future(1),seats:1 });
  assert.ok(Array.isArray(found));
  assert.equal(found[0].id,trip.id);
  assert.equal((await trips.view(outsider,trip.id)).plate,undefined);
  const requests = await Promise.all(crew.slice(5,105).map(passenger =>
    cmd<{id:string}>(passenger,'request',{id:trip.id,seats:1},tx => trips.command(tx,passenger,'request',{id:trip.id,seats:1}))));
  const decisions = await Promise.allSettled(requests.map(request =>
    cmd(owner,'accept',request,tx => trips.command(tx,owner,'accept',request))));
  assert.equal(decisions.filter(item => item.status==='fulfilled').length,1);
  assert.ok(decisions.every(item => item.status==='fulfilled' || item.reason.status===409));
  const confirmed = crew[5 + decisions.findIndex(item => item.status==='fulfilled')];
  const confirmedBooking = requests[decisions.findIndex(item => item.status==='fulfilled')].id;
  assert.equal((await trips.view(confirmed,trip.id)).plate,vehicle.plate);
  await assert.rejects(trips.location(confirmed,trip.id),{ status:404 });
  const closeUp = { id:trip.id };
  await db.query("UPDATE managed_trips SET departure=clock_timestamp()-interval '1 minute',arrival=clock_timestamp()+interval '15 minutes' WHERE id=$1",[trip.id]);
  await cmd(owner,'start',closeUp,tx => trips.command(tx,owner,'start',closeUp));
  await assert.rejects(trips.passengerPin(owner,confirmedBooking),{ status:404 });
  const pin = await trips.passengerPin(confirmed,confirmedBooking);
  await assert.rejects(trips.recordPickup(confirmed,confirmedBooking,{ code:pin.code }),{ status:404 });
  await assert.rejects(trips.recordPickup(owner,confirmedBooking,{ code:pin.code === '000000' ? '111111' : '000000' }),{ status:400 });
  await trips.recordPickup(owner,confirmedBooking,{ code:pin.code });
  await assert.rejects(trips.passengerPin(confirmed,confirmedBooking),{ status:404 });
  const first = await cmd<{sharingId:string}>(owner,'share-start',closeUp,tx => trips.command(tx,owner,'share-start',closeUp));
  const position = { sharingId:first.sharingId,point:[73.834,18.532],accuracy:20,capturedAt:new Date().toISOString() };
  assert.equal((await trips.updateLocation(owner,trip.id,position)).accepted,true);
  assert.equal((await trips.updateLocation(owner,trip.id,position)).accepted,false);
  assert.deepEqual((await trips.location(confirmed,trip.id)).position && ((await trips.location(confirmed,trip.id)).position as { point:number[] }).point,position.point);
  await assert.rejects(trips.location(outsider,trip.id),{ status:404 });
  await assert.rejects(trips.updateLocation(confirmed,trip.id,position),{ status:404 });
  await cmd(owner,'stop-sharing',closeUp,tx => trips.command(tx,owner,'stop-sharing',closeUp));
  assert.equal((await trips.location(confirmed,trip.id)).position,null);
  await assert.rejects(trips.updateLocation(owner,trip.id,position),{ status:404 });
  const second = await cmd<{sharingId:string}>(owner,'share-start',closeUp,tx => trips.command(tx,owner,'share-start',closeUp));
  await trips.updateLocation(owner,trip.id,{...position,sharingId:second.sharingId});
  await cmd(owner,'finish',closeUp,tx => trips.command(tx,owner,'finish',closeUp));
  await assert.rejects(trips.location(confirmed,trip.id),{ status:404 });
  assert.equal((await db.query('SELECT 1 FROM managed_trip_location WHERE trip_id=$1',[trip.id])).rows.length,0);
  await dispatchNotifications(db,120);
  assert.ok((await notifications(db,confirmed.id)).some(item => item.kind==='ManagedBookingConfirmed'));
  assert.ok(!(await notifications(db,outsider.id)).some(item => item.target_id===trip.id));
  const group = await market.command(owner,randomUUID(),'community/create',{
    name:'Synthetic private ride '+owner.id,category:'Campus',description:'Private ride isolation fixture.'
  });
  const privateTrip = await trips.publish(owner,randomUUID(),{...payload,community:group.id});
  await assert.rejects(trips.view(outsider,privateTrip.id),{ status:404 });
  assert.equal(await trips.resumeAfterSignIn(outsider,'/trip/'+privateTrip.id),'/find?notice=ride-unavailable');
  assert.equal(await trips.resumeAfterSignIn(owner,'/trip/'+privateTrip.id),'/trip/'+privateTrip.id);
  await assert.rejects(cmd(outsider,'request',{ id:privateTrip.id,seats:1 },tx =>
    trips.command(tx,outsider,'request',{ id:privateTrip.id,seats:1 })),{ status:404 });
  const newPoint = { point:[73.84,18.555],label:'Synthetic point to retire',evidence:'Synthetic field review',expiry };
  const { id:pointId } = await cmd<{ id:string }>(ops,'add-point',newPoint,tx => drivers.addPoint(tx,ops,newPoint));
  const affected = await trips.publish(owner,randomUUID(),{ ...payload,pickup:pointId,departure:future(5) });
  const bookingInput = { id:affected.id,seats:1 };
  const booking = await cmd<{ id:string }>(rider,'request',bookingInput,tx => trips.command(tx,rider,'request',bookingInput));
  await cmd(owner,'accept',booking,tx => trips.command(tx,owner,'accept',booking));
  const retirement = { id:pointId,reason:'Synthetic point no longer safe' };
  await assert.rejects(cmd(reviewer,'retire-point',retirement,tx => drivers.retirePoint(tx,reviewer,retirement)),{ status:403 });
  assert.deepEqual(await cmd(ops,'retire-point',retirement,tx => drivers.retirePoint(tx,ops,retirement)),
    { id:pointId,cancelled:1,active:0 });
  assert.equal((await trips.view(rider,affected.id)).state,'cancelled');
  assert.equal((await trips.view(rider,affected.id)).bookings[0].state,'cancelled');
  assert.ok(!(await trips.points()).some(point => point.id === pointId));
  await dispatchNotifications(db,120);
  assert.ok((await notifications(db,rider.id)).some(item => item.kind==='ManagedTripCancelled' && item.target_id===affected.id));
  assert.ok((await notifications(db,owner.id)).some(item => item.kind==='ManagedTripCancelled' && item.target_id===affected.id));
  assert.equal((await drivers.settings(ops)).open,true);
  const revoke = { id:owner.id,revision:2,decision:'revoked',reason:'Synthetic verification revoked' };
  await cmd(reviewer,'review-vehicle',revoke,tx => drivers.review(tx,{...reviewer,owner:true},revoke));
  assert.equal((await trips.view(owner,privateTrip.id)).state,'cancelled');
  await assert.rejects(trips.publish(owner,randomUUID(),payload),{ status:409 });
  const lastRetirement = { ...retirement,id:stops[0].id };
  await cmd(ops,'retire-point',lastRetirement,tx => drivers.retirePoint(tx,ops,lastRetirement));
  assert.equal((await drivers.settings(ops)).open,true);
});

test('saved ride alerts are private, deduplicated, expire, and stop when a matching booking confirms',async()=>{
  const {listRideAlerts,expireRideAlerts}=await import('./ride-alerts.ts');
  const passenger:Actor={id:randomUUID(),name:'Synthetic alert passenger',verified:false};
  const driver:Actor={id:randomUUID(),name:'Synthetic alert driver',verified:false};
  const nextDriver:Actor={id:randomUUID(),name:'Synthetic next driver',verified:false};
  for(const item of [passenger,driver,nextDriver]){
    await db.query('INSERT INTO people(id,name) VALUES ($1,$2)',[item.id,item.name]);await db.query('INSERT INTO managed_accounts(id) VALUES ($1)',[item.id]);
  }
  for(const [item,plate] of [[driver,'MH12ALERT1'],[nextDriver,'MH12ALERT2']] as const){
    const vehicle={vehicle:'Synthetic alert vehicle',plate,seats:2};
    await market.mutate(item,randomUUID(),'managed/submit-vehicle',vehicle,tx=>drivers.submit(tx,item,vehicle));
  }
  await db.query('UPDATE managed_market_policy SET open=true WHERE singleton');
  const pickup:Point=[76.1,19.2],dropoff:Point=[76.2,19.2];
  const pins={pickup,dropoff};const travel=future(48);const date=travel.slice(0,10);
  const request={date,timeZone:'UTC',seats:1,pins,remember:true,country:'in',alertLabels:{pickup:'Synthetic origin',dropoff:'Synthetic destination'}};
  const result=await trips.search(passenger,request);assert.ok(!Array.isArray(result));assert.equal(result.rides.length,0);assert.ok('alert' in result&&result.alert);
  const alerts=await listRideAlerts(db,passenger.id);assert.equal(alerts.length,1);assert.equal((await listRideAlerts(db,driver.id)).length,0);
  await trips.search(passenger,request);assert.equal((await listRideAlerts(db,passenger.id)).length,1);
  const route={pickup:{label:'Synthetic pickup',point:pickup},dropoff:{label:'Synthetic dropoff',point:dropoff},departure:travel,seats:2,community:null,country:'in'};
  const ride=await trips.publish(driver,randomUUID(),route);
  const beforeCalls=roadCalls;await dispatchNotifications(db,100);assert.equal(roadCalls,beforeCalls);
  const found=()=>notifications(db,passenger.id).then(items=>items.filter(item=>item.kind==='ManagedRideAlertFound'));
  assert.equal((await found()).length,1);await dispatchNotifications(db,100);assert.equal((await found()).length,1);
  const search=await trips.search(passenger,{...request,remember:false});assert.ok(!Array.isArray(search));assert.equal(search.rides[0].id,ride.id);assert.ok('match' in search.rides[0]);assert.equal(search.rides[0].match.matchPercent,100);
  const command=<T>(actor:Actor,action:string,data:unknown)=>market.mutate(actor,randomUUID(),'managed/'+action,data,tx=>trips.command(tx,actor,action,data)) as Promise<T>;
  const booking=await command<{id:string}>(passenger,'request',{id:ride.id,seats:1,pins});
  await command(driver,'accept',{id:booking.id});assert.equal((await listRideAlerts(db,passenger.id)).length,0);
  await trips.publish(nextDriver,randomUUID(),{...route,departure:future(49)});await dispatchNotifications(db,100);assert.equal((await found()).length,1);
  const empty=await trips.search(passenger,{...request,date:future(96).slice(0,10)});assert.ok(!Array.isArray(empty)&&'alert' in empty&&empty.alert);
  await db.query("UPDATE ride_alerts SET expires_at=clock_timestamp()-interval '1 minute' WHERE actor_id=$1",[passenger.id]);
  await expireRideAlerts(db);await dispatchNotifications(db,100);
  assert.equal((await listRideAlerts(db,passenger.id)).length,0);
  assert.ok((await notifications(db,passenger.id)).some(item=>item.kind==='ManagedRideAlertExpired'));
  const renewed=await trips.search(passenger,{...request,date:future(96).slice(0,10)});assert.ok(!Array.isArray(renewed)&&'alert' in renewed&&renewed.alert);
});

test('route matching ranks actual shared-road coverage before departure time',async()=>{
  await db.query('UPDATE managed_market_policy SET open=true WHERE singleton');
  const riders=Array.from({length:3},(_,i):Actor=>({id:randomUUID(),name:'Synthetic ranking '+i,verified:false}));
  for(const item of riders){await db.query('INSERT INTO people(id,name) VALUES ($1,$2)',[item.id,item.name]);await db.query('INSERT INTO managed_accounts(id) VALUES ($1)',[item.id]);}
  const [passenger,earlier,later]=riders;
  for(const [item,plate] of [[earlier,'MH12RANK1'],[later,'MH12RANK2']] as const){const v={vehicle:'Synthetic rank car',plate,seats:2};await market.mutate(item,randomUUID(),'managed/submit-vehicle',v,tx=>drivers.submit(tx,item,v));}
  const pickup:Point=[77.1,20.2],dropoff:Point=[77.2,20.2];
  const rankTrips=new ManagedTrips(db,market,actor=>({async route(points){const lines:Point[][]=actor===earlier.id?[[pickup,[77.12,20.2],[77.13,20.225],[77.16,20.225],[77.17,20.2],dropoff]]:[points];return {metres:13000,seconds:1800,legs:[{metres:13000,seconds:1800}],lines};}}),'synthetic-rank-key');
  const first=future(72);const input={pickup:{label:'Rank pickup',point:pickup},dropoff:{label:'Rank dropoff',point:dropoff},seats:2,community:null,country:'in'};
  const low=await rankTrips.publish(earlier,randomUUID(),{...input,departure:first});
  const high=await rankTrips.publish(later,randomUUID(),{...input,departure:new Date(Date.parse(first)+120000).toISOString()});
  const results=await rankTrips.search(passenger,{date:first.slice(0,10),timeZone:'UTC',seats:1,country:'in',pins:{pickup,dropoff}});
  assert.ok(!Array.isArray(results));assert.deepEqual(results.rides.map(ride=>ride.id),[high.id,low.id]);
  assert.ok('match' in results.rides[0]&&'match' in results.rides[1]);
  assert.equal(results.rides[0].match.matchPercent,100);assert.ok(results.rides[1].match.matchPercent!<100);
});

test('ride chat, mutual ratings, private concern evidence and driver suspension enforce participation', async () => {
  const driver=crew[100],passenger=crew[101],pending=crew[102];
  const safety=new SafetyOperations(db),interactions=new RideInteractions(db);
  await roles(ops,'safety_reviewer');
  await safety.setAvailability(ops,{open:true,reason:'Synthetic concern workflow'});
  await db.transaction(tx=>drivers.submit(tx,driver,{vehicle:'Synthetic chat car',plate:'CHAT101',seats:3}));
  await db.transaction(tx=>drivers.availability(tx,ops,{open:true,reference:'Synthetic chat workflow'}));
  const payload={pickup:{label:'Chat pickup',point:[73.8,18.54]},dropoff:{label:'Chat drop-off',point:[73.86,18.54]},departure:future(8),seats:3,community:null,country:'in'};
  const command=<T>(actor:Actor,action:string,body:unknown)=>market.mutate(actor,randomUUID(),'managed/'+action,body,tx=>trips.command(tx,actor,action,body)) as Promise<T>;
  const ride=await trips.publish(driver,randomUUID(),payload);
  const booking=await command<{id:string}>(passenger,'request',{id:ride.id,seats:1});
  await command(pending,'request',{id:ride.id,seats:1});
  await assert.rejects(interactions.chat(passenger,ride.id),{status:404});
  await command(driver,'accept',booking);
  await assert.rejects(interactions.chat(pending,ride.id),{status:404});
  await assert.rejects(interactions.send(outsider,ride.id,randomUUID(),{message:'No access'}),{status:404});
  const key=randomUUID();
  const posted=await interactions.send(driver,ride.id,key,{message:'Meet at the bus stop'});
  assert.deepEqual(await interactions.send(driver,ride.id,key,{message:'Meet at the bus stop'}),posted);
  assert.equal((await interactions.chat(passenger,ride.id)).messages[0].body,'Meet at the bus stop');
  await interactions.send(passenger,ride.id,randomUUID(),{message:'Okay'});
  await dispatchNotifications(db,200);
  assert.ok((await notifications(db,passenger.id)).some(event=>event.kind==='ManagedRideChatMessage'&&event.target_id===ride.id));
  assert.ok(!(await notifications(db,pending.id)).some(event=>event.kind==='ManagedRideChatMessage'&&event.target_id===ride.id));
  await assert.rejects(interactions.rate(passenger,booking.id,{rating:5}),{status:404});
  await assert.rejects(safety.submit(outsider,randomUUID(),{category:'other',summary:'Synthetic concern text',managedTripId:ride.id}),{status:404});
  const report=await safety.submit(passenger,randomUUID(),{category:'other',summary:'Synthetic concern text',managedTripId:ride.id});
  const stored=new Map<string,Buffer>();
  const evidence=new SafetyEvidence(db,safety,{url:'https://storage.example',publishableKey:'fixture',encryptionKey:'ab'.repeat(32)},async(input,init)=>{
    const path=String(input).split('/safety-evidence/')[1];
    if(init?.method==='POST'){stored.set(path,Buffer.from(init.body as Uint8Array));return new Response('{}');}
    const file=stored.get(path);return file?new Response(new Uint8Array(file)):new Response('',{status:404});
  });
  const proof=Buffer.from('%PDF-1.4\nSynthetic evidence\n%%EOF');
  const session=(account:Actor)=>({account,access:'fixture'});
  await assert.rejects(evidence.upload(session(outsider),report.id,proof),{status:404});
  const uploaded=await evidence.upload(session(passenger),report.id,proof);
  assert.notDeepEqual(stored.get(passenger.id+'/'+uploaded.id),proof);
  await assert.rejects(evidence.file(session(driver),uploaded.id),{status:404});
  assert.deepEqual((await evidence.file(session(ops),uploaded.id)).bytes,proof);
  await command(driver,'start',ride);
  const code=await trips.passengerPin(passenger,booking.id);
  await trips.recordPickup(driver,booking.id,{code:code.code});
  await command(driver,'finish',ride);
  await assert.rejects(interactions.chat(passenger,ride.id),{status:404});
  assert.equal((await db.query('SELECT 1 FROM managed_chat_messages WHERE trip_id=$1',[ride.id])).rows.length,0);
  assert.ok(!(await notifications(db,passenger.id)).some(item=>item.kind==='ManagedRideChatMessage'&&item.target_id===ride.id));
  await assert.rejects(interactions.send(driver,ride.id,randomUUID(),{message:'Closed'}),{status:404});
  await interactions.rate(passenger,booking.id,{rating:5});
  await interactions.rate(driver,booking.id,{rating:4});
  await interactions.rate(passenger,booking.id,{rating:5});
  await assert.rejects(interactions.rate(passenger,booking.id,{rating:1}),{status:409});
  assert.equal((await trips.view(passenger,ride.id)).driver_rating,5);
  assert.equal((await trips.view(driver,ride.id)).bookings.find(item=>item.id===booking.id)?.passenger_rating,4);
  const next=await trips.publish(driver,randomUUID(),{...payload,departure:future(12)});
  await assert.rejects(safety.setDriverAccess(passenger,report.id,{suspended:true,reason:'Synthetic reason'}),{status:403});
  await safety.setDriverAccess(ops,report.id,{suspended:true,reason:'Synthetic reason'});
  assert.equal((await trips.view(driver,next.id)).state,'cancelled');
  await assert.rejects(trips.publish(driver,randomUUID(),{...payload,departure:future(14)}),{status:409});
  assert.equal((await safety.queue(ops,'all')).find(item=>item.id===report.id)?.driver_suspended,true);
  await safety.close(ops,report.id,{reason:'Synthetic investigation'});
  assert.ok((await safety.queue(ops,'reviewed')).some(item=>item.id===report.id));
  await safety.setDriverAccess(ops,report.id,{suspended:false,reason:'Synthetic resolution'});
  assert.equal((await drivers.vehicle(driver.id))?.driver_suspended,false);
});

test('same-minute route opportunity is driver-only and switching requires driver consent',async()=>{
  const {refreshAdvice,viaPoints,plan}=await import('./route-advice.ts');
  const a:Point=[73.8,18.68],b:Point=[74.58,18.15];
  assert.equal(viaPoints(a,b).length,6);
  const city=await plan(db,router,a,b,new Date());
  assert.equal(city.route?.lines[0].length,6);
  const driver={id:randomUUID(),name:'Synthetic advice driver',verified:false};
  const rider={id:randomUUID(),name:'Synthetic advice rider',verified:false};
  for(const item of [driver,rider]){
    await db.query('INSERT INTO people(id,name) VALUES($1,$2)',[item.id,item.name]);
    await db.query('INSERT INTO managed_accounts(id) VALUES($1)',[item.id]);
  }
  await db.query('UPDATE managed_market_policy SET open=true WHERE singleton');
  await db.transaction(tx=>drivers.submit(tx,driver,{vehicle:'Synthetic car',plate:'ADV1234',seats:2}));
  const pickup:Point=[76.1,20.4],dropoff:Point=[76.3,20.4],mid:Point=[76.2,20.48];
  const departure=future(55);
  await trips.search(rider,{date:departure.slice(0,10),timeZone:'UTC',seats:1,pins:{pickup:mid,dropoff},remember:true,country:'in',alertLabels:{pickup:'Test via',dropoff:'Test end'}});
  const option={...router,alternative:(r:import('../../packages/contracts/road.ts').RoadRoute)=>({...r,lines:[[pickup,mid,dropoff]]})};
  const service=new ManagedTrips(db,market,()=>option,'fixture-key');
  const {id}=await service.publish(driver,randomUUID(),{pickup:{label:'Test start',point:pickup},dropoff:{label:'Test end',point:dropoff},departure,seats:2,community:null,country:'in'});
  await refreshAdvice(db);
  await dispatchNotifications(db,100);
  assert.ok((await service.mine(driver))[0].advice);
  assert.ok((await notifications(db,driver.id)).some(r=>r.kind==='ManagedRouteOpportunity'));
  await assert.rejects(db.transaction(tx=>service.command(tx,rider,'switch-route',{id})),{status:403});
  await db.transaction(tx=>service.command(tx,driver,'switch-route',{id}));
  assert.equal((await service.mine(driver))[0].advice,null);
  assert.deepEqual((await db.query("SELECT route->'lines' AS lines FROM managed_trips WHERE id=$1",[id])).rows[0].lines,[[pickup,mid,dropoff]]);
});
