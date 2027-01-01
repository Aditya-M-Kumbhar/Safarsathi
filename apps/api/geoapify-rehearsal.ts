import type { Database } from './db.ts';
import type { Geoapify } from './geoapify.ts';

const landmarks = ['Shaniwar Wada', 'Pune Railway Station', 'Shivajinagar', 'Hadapsar', 'Kothrud', 'Deccan Gymkhana',
  'Pimpri', 'Chinchwad', 'Swargate', 'Katraj', 'Aundh', 'Baner', 'Balewadi', 'Hinjawadi', 'Wakad', 'Viman Nagar'];
const batchSize = 20;

export async function rehearseGeoapify(db: Database, geo: Geoapify, utcDay: string, closing: () => boolean) {
  const log = (event: string, details: object = {}) => console.log(JSON.stringify({ operation:'geoapify_rehearsal', event, utcDay, ...details }));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(utcDay) || utcDay !== new Date().toISOString().slice(0,10)) return;
  const state = async () => {
    const { rows:[usage] } = await db.query<{ used:number; opening:number|null; by_key:number[] }>(`WITH today AS (
      SELECT * FROM route_credits WHERE window_start=$1::date::timestamp AT TIME ZONE 'UTC'
    ) SELECT coalesce((SELECT used FROM today WHERE window_scope='day'),0)::int AS used,
      (SELECT used-1 FROM today WHERE window_scope='geoapify-opening-balance') AS opening,
      coalesce((SELECT array_agg(used ORDER BY used DESC) FROM today WHERE window_scope LIKE 'geoapify-key:%'),ARRAY[]::int[]) AS by_key`,[utcDay]);
    return usage;
  };
  const starting = await state();
  const target = 10000;
  const perKey = 2990;
  const available = target - starting.used;
  const opening = starting.opening ?? starting.used;
  const keyRoom = Array.from({length:4},(_,index) => Math.max(0,perKey-(starting.by_key[index] ?? opening))).reduce((total,n)=>total+n,0);
  if (available<=0 || keyRoom<available) {
    log('blocked_by_existing_usage',{starting:starting.used,available,keyRoom});
    return;
  }
  const claim = await db.query(`INSERT INTO route_credits(window_scope,window_start,used)
    VALUES ('geoapify-rehearsal', $1::date::timestamp AT TIME ZONE 'UTC',1)
    ON CONFLICT DO NOTHING RETURNING used`,[utcDay]);
  if (!claim.rows.length) return;

  log('started',{starting:starting.used,planned:available,perKey,target});
  let attempted = 0;
  let succeeded = 0;
  let failed = 0;
  while (attempted<available && !failed && !closing() && utcDay===new Date(Date.now()+60_000).toISOString().slice(0,10)) {
    const batch = await Promise.allSettled(Array.from({length:Math.min(batchSize,available-attempted)},(_,index)=>{
      const request = attempted+index;
      const actor = `geoapify-rehearsal:${utcDay}:${request%32}`;
      return geo.autocomplete(actor,landmarks[request%landmarks.length]+' Pune','in');
    }));
    attempted += batch.length;
    succeeded += batch.filter(result=>result.status==='fulfilled').length;
    failed = attempted-succeeded;
    if (attempted===batchSize || attempted%1000===0 || failed) log('progress',{attempted,succeeded,failed,...await state()});
  }
  log(failed || attempted!==available?'stopped':'completed',{attempted,succeeded,failed,...await state()});
}
