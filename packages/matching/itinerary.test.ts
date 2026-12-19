import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ManagedBooking,DriverItinerary} from '../contracts/managed.ts';
import type {Point} from '../contracts/road.ts';
import {metresBetween} from '../geo/geometry.ts';
import {buildDriverItinerary,remainingJourney} from './itinerary.ts';
import {googleMapsDirections,navigationSections,suggestedNavigationMode,waypointLimit} from '../geo/navigation.ts';

const locations:Point[]=[[73.8,18.5],[73.81,18.5],[73.82,18.5],[73.83,18.5],[73.84,18.5],[73.85,18.5]];
const route={metres:6000,seconds:600,lines:[locations],legs:[{metres:6000,seconds:600}]};
const input={pickup:locations[0],dropoff:locations[5],pickupLabel:'Original start',dropoffLabel:'Original destination',state:'published',route};
function booking(id:string,from:number,to:number):ManagedBooking {
  return {id,name:'Passenger '+id,seats:1,state:'confirmed',picked_up_at:null,segment_start_mm:Math.round(metresBetween(locations[0],locations[from])*1000),
    segment_end_mm:Math.round(metresBetween(locations[0],locations[to])*1000),meeting_segment:{pickup:locations[from],dropoff:locations[to],pickupDistance:0,dropoffDistance:0,sharedMetres:Math.round(metresBetween(locations[from],locations[to]))}};
}
const timestamp='2026-12-19T12:00:00Z';
test('orders shared stops by committed route distance, consolidates shared locations and preserves original endpoints',()=>{
  const one=booking('one',1,3),two=booking('two',2,4),three=booking('three',3,5);
  const none=buildDriverItinerary({...input,bookings:[]});
  assert.deepEqual(none.stops.map(s=>s.point),[locations[0],locations[5]]);
  const full=buildDriverItinerary({...input,bookings:[booking('full',0,5)]});
  assert.equal(full.stops.length,2);
  const plan=buildDriverItinerary({...input,bookings:[three,two,one]});
  assert.deepEqual(plan.stops.map(s=>s.point),locations);
  assert.deepEqual(plan.stops[3].actions.map(a=>a.bookingId+':'+a.kind),['one:dropoff','three:pickup']);
  assert.equal(plan.routeMetres,route.metres);
  assert.equal(plan.stops[5].label,'Original destination');
  const active:DriverItinerary={...buildDriverItinerary({...input,state:'active',bookings:[{...one,state:'completed',picked_up_at:timestamp,dropped_off_at:timestamp},
    {...two,state:'cancelled'},three]}),version:'active'};
  const remaining=remainingJourney(active,route.lines,locations[3]);
  assert.deepEqual(remaining.stops.map(s=>s.point),[locations[3],locations[5]]);
  assert.equal(remaining.stops[0].actions.filter(action=>!action.completed).length,1);
  assert.equal(remaining.liveProgress,true);
  assert.equal(remainingJourney(active,route.lines,[73.8,19]).deviated,true);
  assert.equal(remainingJourney(active,route.lines).liveProgress,false);
});

test('navigation sections obey mobile and desktop limits and retain all stops and mode choices',()=>{
  const stops=buildDriverItinerary({...input,bookings:[booking('one',1,3),booking('two',2,4),booking('three',3,5)]}).stops.slice(1);
  const mobile=navigationSections(stops,waypointLimit('Android Mobile'));
  assert.deepEqual(mobile.map(section=>section.length),[4,1]);
  assert.deepEqual(mobile.flat(),stops);
  assert.equal(navigationSections(stops,waypointLimit('Windows Chrome')).length,1);
  const first=mobile[0];const link=new URL(googleMapsDirections(first.at(-1)!.point,{origin:locations[0],waypoints:first.slice(0,-1).map(s=>s.point),mode:'driving',navigate:true}));
  assert.equal(link.searchParams.get('origin'),'18.5,73.8');
  assert.equal(link.searchParams.get('waypoints')?.split('|').length,3);
  assert.equal(link.searchParams.get('destination'),'18.5,73.84');
  assert.equal(suggestedNavigationMode('car',1),'driving');
  assert.equal(suggestedNavigationMode('motorcycle',2),'two-wheeler');
  assert.equal(suggestedNavigationMode(null,1),'two-wheeler');
  assert.equal(new URL(googleMapsDirections(locations[5],{mode:'two-wheeler',country:'in',navigate:true})).searchParams.get('travelmode'),'two-wheeler');
  const unsupported=new URL(googleMapsDirections(locations[5],{mode:'two-wheeler',country:'de',navigate:true}));
  assert.equal(unsupported.searchParams.get('travelmode'),null);
  assert.equal(unsupported.searchParams.get('dir_action'),null);
  const passenger=new URL(googleMapsDirections(locations[5],{origin:locations[4]}));
  assert.equal(passenger.searchParams.get('travelmode'),null);
  assert.equal(passenger.searchParams.get('destination'),'18.5,73.85');
});
