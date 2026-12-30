import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LookupCache} from './lookup-cache.ts';
import {SharedRouteCache,SmartRouter,type RoutingProvider} from './routing.ts';
import {plan} from './route-advice.ts';
import {roadPreview,type Point,type RoadRoute} from '../../packages/contracts/road.ts';
import type {Database} from './db.ts';

const a:Point=[73.80,18.68],b:Point=[74.58,18.15];
const route=(seconds=5000,metres=120000):RoadRoute=>({seconds,metres,lines:[[a,b]],legs:[{seconds,metres}]});
const when=new Date('2026-12-30T12:00:00Z');
const offline={query:async()=>{throw Error('history unavailable');}} as unknown as Database;

test('100 concurrent address lookups share one call, expire, and recover after failure',async()=>{
  let calls=0,now=0;
  const cache=new LookupCache<number>(2,100,()=>now);
  const load=async()=>++calls;
  const results=await Promise.all(Array.from({length:100},()=>cache.lookup('in:pune',load)));
  assert.deepEqual([...new Set(results)],[1]);
  assert.equal(await cache.lookup('us:pune',load),2);
  now=100;
  await assert.rejects(cache.lookup('in:pune',async()=>{throw Error('timeout');}));
  assert.equal(await cache.lookup('in:pune',load),3);
  assert.equal(await cache.lookup('in:pune',load),3);
});
test('100 identical route previews share one provider call even if cache storage fails',async()=>{
  let calls=0;
  const cache=new SharedRouteCache(10,{get:async()=>{throw Error('read');},set:async()=>{throw Error('write');}});
  const provider:RoutingProvider={name:'fixture',async route(){
    calls++;
    return [{provider:'fixture',variant:'default',route:route()}];
  }};
  const router=new SmartRouter({providers:[provider],cache});
  const previews=await Promise.all(Array.from({length:100},()=>router.route([a,b],'drive')));
  assert.ok(previews.every(p=>p?.metres===120000));
  await cache.flush();
  assert.equal(calls,1);
  await router.route([a,b],'drive',{preference:'short'});
  assert.equal(calls,2);
});
test('corrupt cached geometry is ignored, provider errors do not poison retries',async()=>{
  let calls=0;
  const cache=new SharedRouteCache(4,{get:async()=>({route:{...route(),lines:[[[NaN,0],b]]},ttlMs:500}),set:async()=>{}});
  const router=new SmartRouter({cache,log:()=>{},providers:[{name:'fixture',async route(){
    if(++calls===1)throw Error('offline');
    return [{provider:'fixture',variant:'default',route:route()}];
  }}]});
  await assert.rejects(router.route([a,b],'drive'),/offline/);
  assert.equal((await router.route([a,b],'drive'))?.seconds,5000);
});
test('a validated corridor survives direct outage and traffic lookup failure',async()=>{
  const out=await plan(offline,{route:async points=>{if(points.length===2)throw Error('timeout');return route();}},a,b,when);
  assert.equal(out.route?.seconds,5000);
  await assert.rejects(plan(offline,{route:async()=>{throw Error('timeout');}},a,b,when),/timeout/);
});
test('a much better provider alternative is considered even with a Pune corridor',async()=>{
  const out=await plan(offline,{route:async points=>points.length===2?route():route(5200),alternative:()=>route(4000)},a,b,when);
  assert.equal(out.route?.seconds,4000);
});
test('traffic estimates share concurrent work but remain departure-specific',async()=>{
  let calls=0;
  const db={query:async()=>{calls++;return {rows:[]};}} as unknown as Database;
  const port={route:async()=>route()};
  await Promise.all(Array.from({length:100},()=>plan(db,port,a,b,when)));
  assert.equal(calls,1);
  await plan(db,port,a,b,new Date(+when+3600000));
  assert.equal(calls,2);
  assert.ok(roadPreview.safeParse({origin:a,destination:b,departure:when.toISOString()}).success);
  assert.ok(!roadPreview.safeParse({origin:a,destination:b,departure:'unknown'}).success);
});
