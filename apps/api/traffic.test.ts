import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { migrate,openDatabase } from './db.ts';
import { TrafficIntelligence,corridorSpans,probeRange,traceSpans,type Probe } from './traffic.ts';
import { trafficTravelSeconds,trafficGeometry } from '../../packages/matching/traffic.ts';
import type { RoadRoute } from '../../packages/contracts/road.ts';

const route:RoadRoute={lines:[[[73.8,18.5],[73.82,18.5]]],metres:2100,seconds:120,legs:[]};
const now=new Date();
const previous:Probe={point:[73.805,18.5],accuracy:7,capturedAt:new Date(now.getTime()-15000)};
const current:Probe={point:[73.806,18.5],accuracy:7,capturedAt:now};

test('traffic observations exclude reversed travel, GPS jumps, pickup dwell and off-route positions',()=>{
  assert.ok(probeRange(route,previous,current,[]));
  assert.equal(probeRange(route,{...previous,point:current.point},{...current,point:previous.point},[]),null);
  assert.equal(probeRange(route,previous,{...current,point:[74,18.5]},[]),null);
  assert.equal(probeRange(route,previous,{...current,accuracy:100},[]),null);
  assert.equal(probeRange(route,previous,current,[600]),null);
  assert.equal(probeRange(route,previous,{...current,point:[73.806,18.51]},[]),null);
  assert.notEqual(corridorSpans(route)[0].key,corridorSpans({...route,lines:[route.lines[0].slice().reverse() ]})[0].key);
});

test('Valhalla directional edge results are clipped and graph-versioned',()=>{
  const trace={edges:[{id:42,length:1,speed:60},{id:43,length:1,speed:50}],matched_points:[
    {type:'matched',edge_index:0,distance_along_edge:.5},{type:'matched',edge_index:1,distance_along_edge:.4}],confidence_score:.98};
  assert.deepEqual(traceSpans(trace,'2026-12'),[{key:'valhalla:2026-12:42',start:0,end:500,normal:60},{key:'valhalla:2026-12:43',start:500,end:900,normal:50}]);
  assert.deepEqual(traceSpans({...trace,confidence_score:.1},'2026-12'),[]);
});

test('traffic requires three distinct probes, calculates weighted delays and excludes expired data',async()=>{
  const db=await openDatabase();await migrate(db);
  try{
    const traffic=new TrafficIntelligence(db,'synthetic-secret');
    for(const driver of ['one','one','two','three'])traffic.record(driver,route,previous,current,[]);
    for(let i=0;i<50;i++){
      if((await db.query('SELECT COUNT(*)::int AS count FROM traffic_observations')).rows[0].count===3)break;
      await delay(10);
    }
    const count=await db.query('SELECT COUNT(*)::int AS count FROM traffic_observations');assert.equal(count.rows[0].count,3);
    let snapshot=traffic.snapshot('synthetic-route',route);
    for(let i=0;i<50&&!snapshot;i++){await delay(10);snapshot=traffic.snapshot('synthetic-route',route);}
    assert.ok(snapshot);assert.equal(snapshot.coverage,1);assert.equal(snapshot.sections[0].state,'heavy');
    assert.ok(trafficTravelSeconds(120,0,1,snapshot)>120);
    assert.equal(trafficGeometry(route.lines,snapshot).length,1);
    await db.query("UPDATE traffic_observations SET observed_at=clock_timestamp()-interval '20 minutes'");
    const expired=new TrafficIntelligence(db,'synthetic-secret');expired.snapshot('synthetic-route',route);await delay(100);
    assert.equal(expired.snapshot('synthetic-route',route),null);
  }finally{await db.close();}
});

test('traffic travel-time adjustment only affects overlapping covered road portions',()=>{
  const snapshot={source:'valhalla' as const,observedAt:now.toISOString(),coverage:.25,sections:[{from:.25,to:.5,multiplier:2,speedKph:20,state:'heavy' as const}]};
  assert.equal(trafficTravelSeconds(1000,0,1,snapshot),1250);
  assert.equal(trafficTravelSeconds(1000,.5,1,snapshot),500);
  assert.ok(Math.abs(trafficTravelSeconds(1000,.3,.4,snapshot)-200)<1e-8);
});

test('self-hosted Valhalla matches GPS probes and the committed route to the same graph edge',async()=>{
  const db=await openDatabase();await migrate(db);
  try{
    const fetcher:typeof fetch=async(input,init)=>{
      assert.equal(String(input),'http://valhalla.internal/trace_attributes');
      const request=JSON.parse(String(init?.body));
      assert.equal(request.shape_match,'map_snap');
      const routeMatch=request.shape[0].lon===73.8;
      return Response.json({confidence_score:.99,edges:[{id:123,length:2.1,speed:60}],matched_points:[
        {type:'matched',edge_index:0,distance_along_edge:routeMatch?0:.25},
        {type:'matched',edge_index:0,distance_along_edge:routeMatch?1:.3}]});
    };
    const traffic=new TrafficIntelligence(db,'synthetic-secret',{url:'http://valhalla.internal/',graph:'test-map'},fetcher);
    for(const actor of ['one','two','three'])traffic.record(actor,route,previous,current,[]);
    for(let i=0;i<50;i++){if((await db.query('SELECT COUNT(*)::int AS count FROM traffic_observations')).rows[0].count===3)break;await delay(10);}
    const stored=await db.query('SELECT DISTINCT road_key FROM traffic_observations');
    assert.deepEqual(stored.rows,[{road_key:'valhalla:test-map:123'}]);
    let snapshot=traffic.snapshot('synthetic-graph-route',route);
    for(let i=0;i<50&&!snapshot;i++){await delay(10);snapshot=traffic.snapshot('synthetic-graph-route',route);}
    assert.equal(snapshot?.source,'valhalla');assert.equal(snapshot?.coverage,1);
  }finally{await db.close();}
});

test('history excludes sparse observations and caps the learned delay',async()=>{
  const {aggregateTraffic,plan}=await import('./route-advice.ts');
  const db=await openDatabase();
  try{
    await migrate(db);
    const key=corridorSpans(route)[0].key;
    for(let i=1;i<=3;i++){
      await db.query('INSERT INTO traffic_observations VALUES($1,$2,$3,now())',[key,String(i).repeat(64),i*5]);
      await aggregateTraffic(db);
      assert.equal((await db.query('SELECT * FROM corridor_history')).rows.length,i===3?1:0);
    }
    const port={route:async()=>route};
    const run=()=>plan(db,port,route.lines[0][0],route.lines[0][1],new Date());
    assert.equal((await run()).route?.seconds,120);
    for(const weeks of [7,14])await db.query("INSERT INTO corridor_history SELECT day-$1::integer,hour,road_key,speed FROM corridor_history ORDER BY day DESC LIMIT 1",[weeks]);
    assert.equal((await run()).route?.seconds,156);
  }finally{await db.close();}
});

test('US west coast road history uses longitude instead of India time',async()=>{
  const {aggregateTraffic}=await import('./route-advice.ts');
  const db=await openDatabase();
  try{
    await migrate(db);
    const key='corridor:-122.41000,37.77000,-122.42000,37.77000';
    for(let i=1;i<=3;i++)await db.query('INSERT INTO traffic_observations VALUES($1,$2,20,now())',[key,String(i).repeat(64)]);
    await aggregateTraffic(db);
    const row=(await db.query("SELECT hour,extract(hour from now() AT TIME ZONE 'UTC' - interval '8 hours')::int AS expected FROM corridor_history")).rows[0];
    assert.equal(row.hour,row.expected);
  }finally{await db.close();}
});
