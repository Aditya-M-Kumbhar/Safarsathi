import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database, DatabaseQuery } from './db.ts';
import { DomainError } from './market.ts';
import { confirmedEmail, recordEmailContact } from './email-contacts.ts';
import { manualEmail, welcomeEmail } from './email-templates.ts';

export const dailyEmailLimit=299;
export const welcomeBatchSize=12;
type Status='sending'|'accepted'|'failed'|'uncertain';
type Delivery={status:Status;providerId?:string};
type Settings={apiKey:string;from:string;name:string};
type Backfill={url:string;secret:string};
type Contact={account_id:string;email:string;name:string};
const message=z.object({subject:z.string().trim().min(1).max(150).regex(/^[^\r\n]+$/),body:z.string().trim().min(1).max(5000)}).strict();
const direct=message.extend({recipient:z.email().max(254)});
function requireOwner(actor:Actor) {
  if(!actor.owner)throw new DomainError(403,'FORBIDDEN','Only RideNSync administrators can send email.');
}

async function capacity(db:DatabaseQuery) {
  const row=(await db.query<{used:number;today:number;next_at:Date|null}>(`SELECT count(*)::int AS used,
    min(attempted_at)+interval '24 hours' AS next_at,
    count(*) FILTER(WHERE attempted_at >= date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS today
    FROM email_attempts WHERE attempted_at>clock_timestamp()-interval '24 hours'`)).rows[0];
  const remaining=Math.max(0,dailyEmailLimit-row.used);
  return {limit:dailyEmailLimit,used:row.used,today:row.today,remaining,nextAvailableAt:remaining?null:row.next_at};
}

export class EmailDelivery {
  constructor(private readonly db:Database,private readonly settings:Settings|null,private readonly origin:string,
    private readonly backfill?:Backfill,private readonly request=fetch){}

  async configureWorker() {
    await this.db.query('UPDATE email_worker_state SET configured=$1 WHERE singleton AND configured IS DISTINCT FROM $1',[!!this.settings]);
  }

  async nextWelcomeDelay() {
    const row=(await this.db.query<{delay:number|null}>(`SELECT
      (extract(epoch FROM (email_welcome_ready_at($1)-clock_timestamp()))*1000)::float8 AS delay`,[dailyEmailLimit])).rows[0];
    return row.delay===null?60000:Math.max(250,Math.min(60000,Math.ceil(row.delay)));
  }

  async maintain() {
    await this.db.transaction(async tx=>{
      await tx.exec('SELECT pg_advisory_xact_lock(7362301)');
      // A process crash or ambiguous provider response must never trigger a second welcome.
      await tx.exec(`UPDATE email_contacts c SET welcome_state='uncertain' FROM email_attempts e
        WHERE e.account_id=c.account_id AND e.kind='welcome' AND e.status='sending'
          AND e.attempted_at<clock_timestamp()-interval '5 minutes' AND c.welcome_state='sending'`);
      await tx.exec("UPDATE email_attempts SET status='uncertain' WHERE status='sending' AND attempted_at<clock_timestamp()-interval '5 minutes'");
      // The permanent welcome flag lives on the contact. Keep short-lived accounting
      // for ordinary welcome attempts and a longer retry window for manual/uncertain sends.
      await tx.exec(`DELETE FROM email_attempts WHERE id IN (
        SELECT id FROM email_attempts WHERE (kind='welcome' AND status IN ('accepted','failed')
          AND attempted_at<clock_timestamp()-interval '2 days')
          OR (status<>'sending' AND attempted_at<clock_timestamp()-interval '30 days')
        ORDER BY attempted_at LIMIT 1000)`);
    });
  }

  async processWelcomeBatch() {
    let sent=0;
    for(;sent<welcomeBatchSize;sent++){
      if(!await this.processWelcome())break;
    }
    return sent;
  }

  async status(actor:Actor) {
    requireOwner(actor);
    const counts=(await this.db.query<{pending:number;awaiting_address:number;accepted:number;uncertain:number}>(`SELECT
      count(*) FILTER(WHERE welcome_state='pending' AND email IS NOT NULL)::int AS pending,
      count(*) FILTER(WHERE welcome_state='pending' AND email IS NULL)::int AS awaiting_address,
      count(*) FILTER(WHERE welcome_state='accepted')::int AS accepted,
      count(*) FILTER(WHERE welcome_state IN ('uncertain','sending'))::int AS uncertain
      FROM email_contacts c JOIN managed_accounts a ON a.id=c.account_id WHERE a.state='active'`)).rows[0];
    return {configured:!!this.settings,...await capacity(this.db),...counts};
  }

  async driverContact(actor:Actor,id:string) {
    requireOwner(actor);
    const row=(await this.db.query<{email:string|null;name:string}>(`SELECT c.email,p.name FROM managed_driver_vehicles v
      JOIN managed_accounts a ON a.id=v.actor_id AND a.state='active' JOIN people p ON p.id=a.id
      LEFT JOIN email_contacts c ON c.account_id=a.id WHERE a.id=$1`,[id])).rows[0];
    if(!row)throw new DomainError(404,'NOT_FOUND','This driver is unavailable.');
    return row;
  }

  async send(actor:Actor,id:string,raw:unknown,driverId?:string):Promise<Delivery> {
    requireOwner(actor);
    if(!this.settings)throw new DomainError(503,'EMAIL_UNAVAILABLE','Configure Brevo before sending email.');
    const input=driverId?message.parse(raw):direct.parse(raw);
    const recipient=driverId?(await this.driverContact(actor,driverId)).email:direct.parse(raw).recipient.toLowerCase();
    if(!recipient)throw new DomainError(409,'EMAIL_UNAVAILABLE','This driver has no verified email address yet.');
    const hash=createHash('sha256').update(JSON.stringify([recipient,input.subject,input.body,driverId??null])).digest('hex');
    const previous=await this.db.transaction(async tx=>{
      await tx.exec('SELECT pg_advisory_xact_lock(7362301)');
      const existing=(await tx.query<{administrator_id:string;request_hash:string;status:Status;provider_id:string|null}>(
        'SELECT administrator_id,request_hash,status,provider_id FROM email_attempts WHERE id=$1',[id])).rows[0];
      if(existing){
        if(existing.administrator_id!==actor.id||existing.request_hash!==hash)throw new DomainError(409,'CONFLICT','Use a new email request.');
        return {status:existing.status,providerId:existing.provider_id??undefined};
      }
      if(!(await capacity(tx)).remaining)throw new DomainError(429,'EMAIL_LIMIT','The 299-email allowance is exhausted. Try again as capacity becomes available.');
      await tx.query("INSERT INTO email_attempts(id,kind,account_id,administrator_id,request_hash) VALUES ($1,'manual',$2,$3,$4)",[id,driverId??null,actor.id,hash]);
      return null;
    });
    if(previous)return previous;
    const result=await this.deliver(recipient,manualEmail(this.origin,input.subject,input.body));
    await this.complete(id,result);
    return result;
  }

  private async deliver(recipient:string,content:{subject:string;html:string;text:string}):Promise<Delivery> {
    if(!this.settings)return {status:'failed'};
    try {
      const response=await this.request('https://api.brevo.com/v3/smtp/email',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{'api-key':this.settings.apiKey,'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({sender:{name:this.settings.name,email:this.settings.from},to:[{email:recipient}],
          replyTo:{name:'RideNSync',email:'ridensyncofficial@gmail.com'},subject:content.subject,htmlContent:content.html,textContent:content.text}),
      });
      if(!response.ok)return {status:response.status>=500?'uncertain':'failed'};
      const data=await response.json().catch(()=>null) as {messageId?:unknown}|null;
      return typeof data?.messageId==='string'?{status:'accepted',providerId:data.messageId}:{status:'uncertain'};
    }catch{return {status:'uncertain'};}
  }

  private async complete(id:string,result:Delivery,account?:string) {
    await this.db.transaction(async tx=>{
      await tx.query('UPDATE email_attempts SET status=$2,provider_id=$3 WHERE id=$1',[id,result.status,result.providerId??null]);
      if(account)await tx.query(`UPDATE email_contacts SET welcome_state=$2,next_attempt_at=clock_timestamp()+interval '1 hour'
        WHERE account_id=$1 AND welcome_state='sending'`,[account,result.status==='failed'?'pending':result.status]);
    });
  }

  async processWelcome() {
    if(!this.settings)return false;
    const job=await this.db.transaction(async tx=>{
      await tx.exec('SELECT pg_advisory_xact_lock(7362301)');
      if(!(await capacity(tx)).remaining)return null;
      if((await tx.query("SELECT 1 FROM email_attempts WHERE kind='welcome' AND status IN ('failed','uncertain') AND attempted_at>clock_timestamp()-interval '5 minutes' LIMIT 1")).rows.length)return null;
      const contact=(await tx.query<Contact>(`SELECT c.account_id,c.email,p.name FROM email_contacts c
        JOIN managed_accounts a ON a.id=c.account_id AND a.state='active' JOIN people p ON p.id=a.id
        WHERE c.welcome_state='pending' AND c.email IS NOT NULL AND c.next_attempt_at<=clock_timestamp()
        ORDER BY c.next_attempt_at,c.account_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED`)).rows[0];
      if(!contact)return null;
      const id=randomUUID();
      await tx.query("UPDATE email_contacts SET welcome_state='sending' WHERE account_id=$1",[contact.account_id]);
      await tx.query("INSERT INTO email_attempts(id,kind,account_id) VALUES ($1,'welcome',$2)",[id,contact.account_id]);
      return {id,contact};
    });
    if(!job)return false;
    const result=await this.deliver(job.contact.email,welcomeEmail(this.origin,job.contact.name));
    await this.complete(job.id,result,job.contact.account_id);
    return result.status==='accepted';
  }

  async recoverExistingAddress() {
    if(!this.settings||!this.backfill)return;
    const candidate=await this.db.transaction(async tx=>{
      const row=(await tx.query<{account_id:string}>(`SELECT c.account_id FROM email_contacts c JOIN managed_accounts a ON a.id=c.account_id
        WHERE c.email IS NULL AND c.welcome_state='pending' AND c.next_attempt_at<=clock_timestamp() AND a.state='active' ORDER BY c.next_attempt_at,c.account_id
        LIMIT 1 FOR UPDATE OF c SKIP LOCKED`)).rows[0];
      if(row)await tx.query("UPDATE email_contacts SET next_attempt_at=clock_timestamp()+interval '1 day' WHERE account_id=$1",[row.account_id]);
      return row;
    });
    if(!candidate)return;
    const response=await this.request(this.backfill.url+'/auth/v1/admin/users/'+candidate.account_id,{
      headers:{apikey:this.backfill.secret},redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!response.ok)return;
    const record=await response.json() as {id?:string;email?:unknown;email_confirmed_at?:unknown;last_sign_in_at?:unknown};
    const email=record.id===candidate.account_id&&record.last_sign_in_at?confirmedEmail(record):undefined;
    if(email)await this.db.transaction(async tx=>{
      const current=(await tx.query('SELECT email FROM email_contacts WHERE account_id=$1 FOR UPDATE',[candidate.account_id])).rows[0];
      if(!current?.email)await recordEmailContact(tx,candidate.account_id,email);
    });
  }
}
