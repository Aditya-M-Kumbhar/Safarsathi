import type { Database } from './db.ts';
import type { Geoapify } from './geoapify.ts';

const landmarks = ['Shaniwar Wada', 'Pune Railway Station', 'Shivajinagar', 'Hadapsar', 'Kothrud', 'Deccan Gymkhana',
  'Pimpri', 'Chinchwad', 'Swargate', 'Katraj', 'Aundh', 'Baner', 'Balewadi', 'Hinjawadi', 'Wakad', 'Viman Nagar'];
const batchSize = 20;
const leaseSeconds = 120;
const completedLease = 100_000;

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
  const dayStart = "$1::date::timestamp AT TIME ZONE 'UTC'";
  const elapsed = `floor(extract(epoch FROM statement_timestamp()-(${dayStart})))::int`;
  const {rows:[claim]} = await db.query<{used:number}>(`INSERT INTO route_credits(window_scope,window_start,used)
    VALUES ('geoapify-rehearsal',${dayStart},${elapsed}+${leaseSeconds})
    ON CONFLICT (window_scope,window_start) DO UPDATE SET used=excluded.used
      WHERE route_credits.used <= ${elapsed} RETURNING used`,[utcDay]);
  if (!claim) return;

  log('started',{starting:starting.used,planned:available,perKey,target});
  let attempted = 0;
  let succeeded = 0;
  let failed = 0;
  let lease = claim.used;
  try {
    while (attempted<available && !failed && !closing() && utcDay===new Date(Date.now()+60_000).toISOString().slice(0,10)) {
      const {rows:[renewal]} = await db.query<{used:number}>(`UPDATE route_credits SET used=${elapsed}+${leaseSeconds}
        WHERE window_scope='geoapify-rehearsal' AND window_start=${dayStart} AND used=$2 AND used>${elapsed} RETURNING used`,[utcDay,lease]);
      if (!renewal) {
        log('lease_lost',{attempted,succeeded,failed});
        return;
      }
      lease = renewal.used;
      const batch = await Promise.allSettled(Array.from({length:Math.min(batchSize,available-attempted)},(_,index)=>{
        const request = starting.used+attempted+index;
        const actor = `geoapify-rehearsal:${utcDay}:${request%32}`;
        return geo.autocomplete(actor,landmarks[request%landmarks.length]+' Pune','in');
      }));
      attempted += batch.length;
      succeeded += batch.filter(result=>result.status==='fulfilled').length;
      failed = attempted-succeeded;
      if (attempted===batchSize || attempted%1000===0 || failed) log('progress',{attempted,succeeded,failed,...await state()});
    }
    log(failed || attempted!==available?'stopped':'completed',{attempted,succeeded,failed,...await state()});
  } finally {
    const next = closing() && !failed && attempted<available ? 1 : completedLease;
    await db.query(`UPDATE route_credits SET used=$3 WHERE window_scope='geoapify-rehearsal' AND window_start=${dayStart} AND used=$2`,[utcDay,lease,next]);
  }
}
