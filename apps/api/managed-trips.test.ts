import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Actor } from '../../packages/contracts/index.ts';
import type { RoutingPort } from '../../packages/contracts/road.ts';
import { migrate, openDatabase, type Database } from './db.ts';
import { Market } from './market.ts';
import { DriverOperations } from './drivers.ts';
import { ManagedTrips } from './managed-trips.ts';
import { SafetyOperations } from './safety.ts';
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

test('managed driver review, publication, concurrent bookings and private tracking work together', async () => {
  const cmd = <T>(actor: Actor, action: string, payload: unknown, perform: Parameters<Market['mutate']>[4]) =>
    market.mutate(actor,randomUUID(),'managed/' + action,payload,perform) as Promise<T>;
  const vehicle = { vehicle:'Synthetic blue car',plate:'MH12TEST01',seats:1 };
  const application = await cmd<{ id:string }>(owner,'submit-vehicle',vehicle,tx => drivers.submit(tx,owner,vehicle));
  assert.equal((await drivers.vehicle(owner.id))?.state,'pending');
  await assert.rejects(drivers.queue(reviewerBase),{ status:403 });
  const decision = { id:application.id,revision:1,decision:'approved',evidence:'Synthetic paper check',licence:expiry,registration:expiry,insurance:expiry };
  await assert.rejects(cmd(reviewerBase,'review-vehicle',decision,tx => drivers.review(tx,reviewerBase,decision)),{ status:403 });
  await cmd(reviewer,'review-vehicle',decision,tx => drivers.review(tx,reviewer,decision));
  assert.equal((await drivers.vehicle(owner.id))?.state,'approved');
  await assert.rejects(cmd(reviewer,'review-vehicle',decision,tx => drivers.review(tx,reviewer,decision)),{ status:409 });
  const launch = { open:true,reference:'Synthetic approved pilot scope' };
  await assert.rejects(cmd(ops,'availability',launch,tx => drivers.availability(tx,ops,launch)),{ status:409 });
  const stops = await Promise.all([[73.83,18.53],[73.85,18.54]].map((point,index) => {
    const value = { point,label:'Synthetic meeting point ' + index,evidence:'Synthetic field review',expiry };
    return cmd<{ id:string }>(ops,'add-point',value,tx => drivers.addPoint(tx,ops,value));
  }));
  const departure = future(2);
  const payload = { pickup:stops[0].id,dropoff:stops[1].id,departure,seats:1,community:null };
  await assert.rejects(trips.publish(owner,randomUUID(),payload),{ status:503 });
  await new SafetyOperations(db).setAvailability(ops,{ open:true,reason:'Synthetic supervised test intake' });
  await cmd(ops,'availability',launch,tx => drivers.availability(tx,ops,launch));
  await assert.rejects(trips.publish(rider,randomUUID(),payload),{ status:409 });
  const key = randomUUID();
  const trip = await trips.publish(owner,key,payload);
  assert.deepEqual(await trips.publish(owner,key,payload),trip);
  assert.equal(roadCalls,1);
  const found = await trips.search(rider,{ pickup:payload.pickup,dropoff:payload.dropoff,start:future(1),seats:1 });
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
  await assert.rejects(cmd(outsider,'request',{ id:privateTrip.id,seats:1 },tx =>
    trips.command(tx,outsider,'request',{ id:privateTrip.id,seats:1 })),{ status:404 });
  const revoke = { id:owner.id,revision:2,decision:'revoked',reason:'Synthetic verification revoked' };
  await cmd(reviewer,'review-vehicle',revoke,tx => drivers.review(tx,reviewer,revoke));
  assert.equal((await trips.view(owner,privateTrip.id)).state,'cancelled');
  await assert.rejects(trips.publish(owner,randomUUID(),payload),{ status:409 });
});
