import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Point,RoutingPort } from '../contracts/road.ts';
import type { RidePins } from '../contracts/managed.ts';
import { metresBetween } from '../geo/geometry.ts';
import { optimizeWalkingMeetings } from './walking-meetings.ts';

test('a pedestrian crossing can beat the nearest straight-line pickup and drop-off',async()=>{
  const start:Point=[73.80,18.53],end:Point=[73.84,18.53];
  const pickup:Point=[73.81,18.53],dropoff:Point=[73.83,18.53];
  const requested:RidePins={pickup:[73.81,18.531],dropoff:[73.83,18.531]};
  const range={pickup:Math.round(metresBetween(start,pickup)*1000),dropoff:Math.round(metresBetween(start,dropoff)*1000)};
  const baseline={range,match:{pickup,dropoff,pickupDistance:111,dropoffDistance:111,sharedMetres:Math.round(metresBetween(pickup,dropoff))}};
  const calls:Point[][]=[];
  const routing:RoutingPort={async route(points,mode){
    assert.equal(mode,'walk'); calls.push(points);
    const [from,to]=points;
    const crossing=from[1]===requested.pickup[1] ? to[0]<pickup[0] : from[0]>dropoff[0];
    const metres=crossing ? 220 : 950;
    return {metres,seconds:Math.round(metres/1.2),lines:[points],legs:[{metres,seconds:Math.round(metres/1.2)}]};
  }};
  const result=await optimizeWalkingMeetings([[start,end]],requested,baseline,2,1,[],routing);
  assert.equal(calls.length,6);
  assert.ok(result.match.pickup[0]<pickup[0]);
  assert.ok(result.match.dropoff[0]>dropoff[0]);
  assert.equal(result.match.pickupWalk?.metres,220);
  assert.equal(result.match.dropoffWalk?.metres,220);
  assert.deepEqual(result.match.requestedPins,requested);
  const blocked=await optimizeWalkingMeetings([[start,end]],requested,baseline,2,1,
    [{pickup:range.dropoff,dropoff:range.dropoff+500000,seats:2}],routing);
  assert.ok(blocked.range.dropoff<=range.dropoff);
  const fallback=await optimizeWalkingMeetings([[start,end]],requested,baseline,2,1,[],{route:async()=>null});
  assert.deepEqual(fallback.match.pickup,pickup);
  assert.equal(fallback.match.pickupWalk,undefined);
});
