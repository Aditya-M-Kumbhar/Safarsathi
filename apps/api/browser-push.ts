import { createHash } from 'node:crypto';
import webPush from 'web-push';
import { z } from 'zod';
import type { Database } from './db.ts';
import { DomainError } from './market.ts';

export const pushMessages:Record<string,string>={
  ManagedRouteOpportunity:'More potential riders with the same estimated arrival minute. Review the alternative in My rides.',
  ManagedDriverReapply:'Please review the administrator comments, correct your driver application and reapply.',
  ManagedDriverStageOnePassed:'Stage 1 passed. Your driver application is awaiting final administrator review in Stage 2.',
  ManagedSeatRequested:'A passenger requested seats on your ride.',
  ManagedActiveSeatRequested:'A passenger wants to join your journey in progress.',
  ManagedJourneyUpdated:'Your journey has a new passenger. Open RideNSync to review your updated stops.',
  ManagedFareOffered:'A new seat price has been offered.',
  ManagedBookingConfirmed:'Your seat request was confirmed.',
  ManagedBookingDeclined:'Your seat request was declined.',
  ManagedBookingCancelled:'A seat request was cancelled.',
  ManagedTripStarted:'Your driver has started the ride.',
  ManagedTripCancelled:'Your ride was cancelled.',
  ManagedRideChatMessage:'You have a new ride chat message.',
};
const endpoint=z.url().max(2048).refine(raw=>{
  const url=new URL(raw);
  const host=url.hostname;
  const allowed=host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host==='web.push.apple.com'||
    host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com');
  return allowed&&url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&!url.hash;
},'This browser push service is unsupported.');
const key=(bytes:number)=>z.string().regex(/^[\w-]+$/).refine(value=>Buffer.from(value,'base64url').length===bytes);
const subscription=z.object({endpoint,keys:z.object({p256dh:key(65),auth:key(16)}).strict()}).strict();
type Keys={public_key:string;private_key:string};
type Job={event_id:string;account_id:string;endpoint:string;p256dh:string;auth:string;kind:string;target_id:string;attempts:number};
export const browserSession=(cookie:string)=>createHash('sha256').update(cookie).digest('hex');

export class BrowserPush {
  private keys?:Keys;
  constructor(private readonly db:Database,private readonly request=fetch){}
  async initialize(){
    const generated=webPush.generateVAPIDKeys();
    await this.db.query('INSERT INTO browser_push_keys(singleton,public_key,private_key) VALUES(true,$1,$2) ON CONFLICT DO NOTHING',[generated.publicKey,generated.privateKey]);
    this.keys=(await this.db.query<Keys>('SELECT public_key,private_key FROM browser_push_keys WHERE singleton')).rows[0];
  }
  publicKey(){
    if(!this.keys)throw new DomainError(503,'PUSH_UNAVAILABLE','Background alerts are temporarily unavailable.');
    return {publicKey:this.keys.public_key};
  }
  async subscribe(account:string,cookie:string,raw:unknown){
    this.publicKey();
    const value=subscription.parse(raw),session=browserSession(cookie);
    await this.db.transaction(async tx=>{
      if(!(await tx.query(`SELECT 1 FROM web_sessions s JOIN managed_accounts a ON a.id=s.account_id AND a.state='active'
        WHERE s.id=$1 AND s.account_id=$2 AND s.expires>clock_timestamp() FOR UPDATE OF s`,[session,account])).rows.length)
        throw new DomainError(401,'SIGN_IN_REQUIRED','Sign in again to enable background alerts.');
      // A browser endpoint belongs to only one signed-in account.
      await tx.exec('SELECT pg_advisory_xact_lock(7362401)');
      const old=(await tx.query<{account_id:string}>('SELECT account_id FROM browser_push_subscriptions WHERE endpoint=$1',[value.endpoint])).rows[0];
      if(old&&old.account_id!==account)await tx.query('DELETE FROM browser_push_subscriptions WHERE endpoint=$1',[value.endpoint]);
      await tx.query(`INSERT INTO browser_push_subscriptions(endpoint,account_id,session_id,p256dh,auth) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(endpoint) DO UPDATE SET session_id=EXCLUDED.session_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,updated_at=clock_timestamp()`,
      [value.endpoint,account,session,value.keys.p256dh,value.keys.auth]);
      await tx.query(`DELETE FROM browser_push_subscriptions WHERE account_id=$1 AND endpoint IN
        (SELECT endpoint FROM browser_push_subscriptions WHERE account_id=$1 ORDER BY updated_at DESC,endpoint OFFSET 10)`,[account]);
    });
    return {enabled:true};
  }
  async unsubscribe(account:string,raw:unknown){
    const value=z.object({endpoint}).strict().parse(raw);
    await this.db.query('DELETE FROM browser_push_subscriptions WHERE account_id=$1 AND endpoint=$2',[account,value.endpoint]);
    return {enabled:false};
  }
  async process(){
    if(!this.keys)return;
    const job=await this.db.transaction(async tx=>{
      await tx.exec(`DELETE FROM browser_push_jobs j USING notifications n WHERE n.event_id=j.event_id AND n.actor_id=j.account_id
        AND (n.created_at<clock_timestamp()-interval '20 minutes' OR n.read_at IS NOT NULL OR
        (n.kind='ManagedRideChatMessage' AND NOT EXISTS(SELECT 1 FROM managed_trips t WHERE t.id=n.target_id AND t.state IN ('published','active'))))`);
      await tx.exec(`DELETE FROM browser_push_subscriptions s USING managed_accounts a WHERE a.id=s.account_id AND
        (a.state<>'active' OR s.updated_at<clock_timestamp()-interval '90 days')`);
      const row=(await tx.query<Job>(`SELECT j.event_id,j.account_id,j.endpoint,j.attempts,s.p256dh,s.auth,n.kind,n.target_id
        FROM browser_push_jobs j JOIN browser_push_subscriptions s ON s.endpoint=j.endpoint AND s.account_id=j.account_id
        JOIN notifications n ON n.event_id=j.event_id AND n.actor_id=j.account_id
        WHERE j.next_attempt_at<=clock_timestamp() AND n.read_at IS NULL ORDER BY j.next_attempt_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED`)).rows[0];
      if(row)await tx.query("UPDATE browser_push_jobs SET attempts=attempts+1,next_attempt_at=clock_timestamp()+interval '1 minute' WHERE event_id=$1 AND endpoint=$2",[row.event_id,row.endpoint]);
      return row;
    });
    if(!job)return;
    const body=pushMessages[job.kind];
    if(job.kind==='ManagedDriverStageOnePassed'&&!(await this.db.query("SELECT 1 FROM managed_driver_vehicles WHERE actor_id=$1 AND screening_id=$2 AND stage_one_passed AND state='pending'",[job.account_id,job.target_id])).rows.length){await this.remove(job);return;}
    if(job.kind==='ManagedDriverReapply'&&!(await this.db.query("SELECT 1 FROM driver_feedback f JOIN managed_driver_vehicles v ON f.actor_id=v.actor_id WHERE f.id=$1 AND v.actor_id=$2 AND v.state='rejected' AND v.revision=f.revision+1",[job.target_id,job.account_id])).rows.length){await this.remove(job);return;}
    if(job.kind==='ManagedRouteOpportunity'&&!(await this.db.query("SELECT FROM route_advice a JOIN managed_trips t ON t.id=a.trip_id WHERE t.driver_id=$1 AND t.id=$2 AND t.state='published' AND t.departure>now() AND a.gain>0 AND a.checked_at>now()-interval '2 minutes' AND NOT EXISTS(SELECT FROM managed_trip_bookings WHERE trip_id=t.id)",[job.account_id,job.target_id])).rows.length){await this.remove(job);return;}
    const stillSubscribed=(await this.db.query('SELECT 1 FROM browser_push_subscriptions WHERE endpoint=$1 AND account_id=$2',[job.endpoint,job.account_id])).rows.length;
    if(!body||!stillSubscribed){await this.remove(job);return;}
    let status=0;
    try{
      // Use the library for encryption and VAPID, with a bounded HTTPS request and no redirects.
      endpoint.parse(job.endpoint);
      const push=webPush.generateRequestDetails({endpoint:job.endpoint,keys:{p256dh:job.p256dh,auth:job.auth}},
        JSON.stringify({body,tag:'safar-'+job.event_id,target:job.kind==='ManagedRouteOpportunity'?'/my-rides':['ManagedDriverStageOnePassed','ManagedDriverReapply'].includes(job.kind)?'/driver':'/trip/'+job.target_id+(job.kind==='ManagedRideChatMessage'?'/chat':'')}),
        {TTL:120,urgency:'high',vapidDetails:{subject:'mailto:ridensyncofficial@gmail.com',publicKey:this.keys.public_key,privateKey:this.keys.private_key}});
      const response=await this.request(push.endpoint,{method:'POST',headers:push.headers,body:push.body?new Uint8Array(push.body):undefined,
        redirect:'error',signal:AbortSignal.timeout(5000)});
      status=response.status;
    }catch{/* Retry a transient failure within the notification lifetime. */}
    if(status===404||status===410){
      await this.db.query('DELETE FROM browser_push_subscriptions WHERE endpoint=$1 AND account_id=$2',[job.endpoint,job.account_id]);
    }else if((status>=200&&status<300)||(status>=400&&status<500&&status!==429)||job.attempts>=3)await this.remove(job);
  }
  private async remove(job:Job){
    await this.db.query('DELETE FROM browser_push_jobs WHERE event_id=$1 AND endpoint=$2 AND account_id=$3',[job.event_id,job.endpoint,job.account_id]);
  }
}
