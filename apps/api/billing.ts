import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Database, DatabaseQuery } from './db.ts';
import type { Actor } from '../../packages/contracts/index.ts';
import { membershipAmount, membershipCurrency, membershipCycles, type BillingReceipt, type BillingStatus } from '../../packages/contracts/billing.ts';
import { DomainError } from './market.ts';

type Keys = { keyId:string; keySecret:string; webhookSecret:string };
const providerId = (prefix:string) => z.string().regex(new RegExp('^'+prefix+'_[A-Za-z0-9]+$')).max(80);
const subId = providerId('sub');
const payId = providerId('pay');
const planId = providerId('plan');
const status = z.enum(['created','authenticated','active','pending','halted','paused','cancelled','completed','expired']);
const terminal = ['cancelled','completed','expired'];
const subscription = z.object({id:subId,plan_id:planId,status,quantity:z.literal(1)});
const plan = z.object({id:planId,period:z.literal('monthly'),interval:z.literal(1),item:z.object({amount:z.literal(membershipAmount),currency:z.literal(membershipCurrency)})});
const invoice = z.object({id:providerId('inv'),status:z.string(),payment_id:payId.nullable().optional(),amount_paid:z.number().int(),currency:z.string(),
  billing_start:z.number().int().nullable().optional(),billing_end:z.number().int().nullable().optional(),paid_at:z.number().int().nullable().optional()});
const payment = z.object({id:payId,amount:z.number().int(),currency:z.string(),status:z.string(),amount_refunded:z.number().int().default(0)});
const verified = (secret:string,body:Buffer|string,signature:unknown) => typeof signature==='string' && /^[a-f0-9]{64}$/i.test(signature) &&
  timingSafeEqual(createHmac('sha256',secret).update(body).digest(),Buffer.from(signature,'hex'));
const unavailable = () => new DomainError(503,'BILLING_UNAVAILABLE','Subscription payments are temporarily unavailable. Try again later.');
const forbidden = () => new DomainError(403,'FORBIDDEN','This action requires an authorised account.');
const epoch = (seconds:number) => new Date(seconds*1000);

export class Razorpay {
  constructor(readonly keys:Keys,private readonly request=fetch) {}
  private async call(path:string,body?:object) {
    let result:Response;
    try {
      result=await this.request('https://api.razorpay.com/v1/'+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(4500),
        headers:{Authorization:'Basic '+Buffer.from(this.keys.keyId+':'+this.keys.keySecret).toString('base64'),'Content-Type':'application/json'},
        body:body?JSON.stringify(body):undefined});
      if(!result.ok)throw unavailable();
      return await result.json() as unknown;
    }catch{throw unavailable();}
  }
  async plan(id?:string|null) {
    return plan.parse(await this.call(id?'plans/'+planId.parse(id):'plans',id?undefined:{period:'monthly',interval:1,
      item:{name:'RideNSync membership',amount:membershipAmount,currency:membershipCurrency,description:'Monthly platform membership'}}));
  }
  async create(plan:string,account:string) {
    return subscription.parse(await this.call('subscriptions',{plan_id:plan,total_count:membershipCycles,quantity:1,customer_notify:true,
      expire_by:Math.floor(Date.now()/1000)+3600,notes:{ridensync_account_id:account}}));
  }
  async subscription(id:string) {return subscription.parse(await this.call('subscriptions/'+subId.parse(id)));}
  async cancel(id:string) {return subscription.parse(await this.call('subscriptions/'+subId.parse(id)+'/cancel',{cancel_at_cycle_end:false}));}
  async invoices(id:string) {
    const items:z.infer<typeof invoice>[]=[];
    for(let skip=0;skip<400;skip+=100){
      const response=z.object({items:z.array(invoice)}).parse(await this.call('invoices?'+new URLSearchParams({subscription_id:subId.parse(id),count:'100',skip:String(skip)})));
      items.push(...response.items);
      if(response.items.length<100)break;
    }
    return items;
  }
  async payment(id:string) {return payment.parse(await this.call('payments/'+payId.parse(id)));}
}

type Policy = { enabled:boolean|null; plan_id:string|null } & Record<string,unknown>;
type Stored = { provider_id:string; account_id:string;plan_id:string;state:string;cancellation_requested:boolean;last_checked_at:Date|null;next_check_at:Date } & Record<string,unknown>;
type Event = { event_id:string;event_type:string;provider_id:string|null;payment_id:string|null;attempts:number } & Record<string,unknown>;

export class Billing {
  private running=false;
  constructor(private readonly db:Database,private readonly provider:Razorpay|null,private readonly defaultEnabled=false) {}
  private get configured(){return Boolean(this.provider?.keys.keyId.startsWith('rzp_live_'));}
  private async policy(db:DatabaseQuery=this.db,lock='' ){
    return (await db.query<Policy>('SELECT enabled,plan_id FROM billing_policy WHERE singleton '+lock)).rows[0];
  }
  private enabled(policy:Policy){return this.configured && (policy.enabled??this.defaultEnabled);}
  async initialize(){
    await this.db.transaction(async tx=>{
      const current=(await tx.query<Policy & {deployment_enabled:boolean}>('SELECT * FROM billing_policy WHERE singleton FOR UPDATE')).rows[0];
      if(current.deployment_enabled===this.defaultEnabled)return;
      if(this.defaultEnabled)await this.ensurePlan(tx,current);
      await tx.query('UPDATE billing_policy SET enabled=NULL,deployment_enabled=$1 WHERE singleton',[this.defaultEnabled]);
    });
  }
  private async latest(db:DatabaseQuery,account:string,lock=false){
    return (await db.query<Stored>('SELECT * FROM billing_subscriptions WHERE account_id=$1 ORDER BY created_at DESC,provider_id DESC LIMIT 1'+(lock?' FOR UPDATE':''),[account])).rows[0];
  }
  private async paidUntil(db:DatabaseQuery,account:string){
    return (await db.query<{until:Date|null}>(`SELECT max(p.period_end) AS until FROM billing_payments p JOIN billing_subscriptions s ON s.provider_id=p.provider_id
      WHERE s.account_id=$1 AND NOT p.refunded AND p.period_start<=clock_timestamp() AND p.period_end>clock_timestamp()`,[account])).rows[0].until;
  }
  async settings(actor:Actor|null):Promise<BillingStatus>{
    const enabled=this.enabled(await this.policy());
    const [latest,until]=actor?await Promise.all([this.latest(this.db,actor.id),this.paidUntil(this.db,actor.id)]):[undefined,null];
    return {enabled,entitled:Boolean(actor?.owner||until),paidUntil:until?.toISOString()??null,
      subscription:latest?{state:latest.state,cancellationRequested:latest.cancellation_requested}:null,
      ...(actor?.owner?{admin:{configured:this.configured,canManage:actor.assurance==='aal2',pendingCancellations:Number((await this.db.query<{count:number}>(
        "SELECT count(*)::int AS count FROM billing_subscriptions WHERE cancellation_requested AND state NOT IN ('cancelled','completed','expired')")).rows[0].count)}}:{})};
  }
  async requireMembership(actor:Actor,db:DatabaseQuery=this.db){
    if(actor.owner||!this.enabled(await this.policy(db,'FOR SHARE')))return;
    if(!await this.paidUntil(db,actor.id))throw new DomainError(402,'MEMBERSHIP_REQUIRED','A RideNSync membership is required to publish or request a new ride.');
  }
  private async ensurePlan(tx:DatabaseQuery,policy:Policy){
    if(!this.provider||!this.configured)throw unavailable();
    const selected=await this.provider.plan(policy.plan_id);
    if(!policy.plan_id)await tx.query('UPDATE billing_policy SET plan_id=$1 WHERE singleton',[selected.id]);
    return selected.id;
  }
  async setEnabled(actor:Actor,input:unknown){
    if(!actor.owner||actor.assurance!=='aal2')throw forbidden();
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(input);
    await this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR UPDATE');
      if(enabled)await this.ensurePlan(tx,policy);
      await tx.query('UPDATE billing_policy SET enabled=$1 WHERE singleton',[enabled]);
      if(!enabled)await tx.query("UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp() WHERE state NOT IN ('cancelled','completed','expired')");
      await tx.query('INSERT INTO operational_audit(id,actor_id,action,reason) VALUES ($1,$2,$3,$4)',[randomUUID(),actor.id,'billing_availability',enabled?'enabled':'disabled']);
    });
    return this.settings(actor);
  }
  async checkout(actor:Actor,input:unknown){
    z.object({accepted:z.literal(true)}).strict().parse(input);
    if(actor.owner)throw new DomainError(409,'OWNER_ACCESS','Your administrator account already has access.');
    const initial=await this.policy();
    if(this.enabled(initial)&&!initial.plan_id)await this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR UPDATE');
      if(this.enabled(policy)&&!policy.plan_id)await this.ensurePlan(tx,policy);
    });
    return this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR SHARE');
      if(!this.enabled(policy)||!this.provider||!policy.plan_id)throw unavailable();
      await tx.query('SELECT id FROM managed_accounts WHERE id=$1 FOR UPDATE',[actor.id]);
      if(await this.paidUntil(tx,actor.id))throw new DomainError(409,'ALREADY_SUBSCRIBED','Your membership is already active.');
      const existing=await this.latest(tx,actor.id,true);
      if(existing&&!terminal.includes(existing.state)){
        const fresh=await this.provider.subscription(existing.provider_id);
        await this.storeState(tx,existing,fresh);
        if(!terminal.includes(fresh.status)){
          if(fresh.status!=='created'||existing.cancellation_requested)throw new DomainError(409,'SUBSCRIPTION_PENDING','Check your existing subscription or cancel its renewal before starting a new one.');
          return {keyId:this.provider.keys.keyId,subscriptionId:existing.provider_id};
        }
      }
      if(existing){
        await this.sync(tx,existing.provider_id);
        if(await this.paidUntil(tx,actor.id))throw new DomainError(409,'ALREADY_SUBSCRIBED','Your membership is already active.');
      }
      const chosen=policy.plan_id;
      const recent=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM billing_subscriptions WHERE account_id=$1 AND created_at>clock_timestamp()-interval '1 day'",[actor.id])).rows[0].count;
      if(recent>=5)throw new DomainError(429,'CHECKOUT_LIMIT','Too many new subscription attempts. Please contact support or try again tomorrow.');
      const created=await this.provider.create(chosen,actor.id);
      if(created.plan_id!==chosen||created.status!=='created')throw unavailable();
      await tx.query('INSERT INTO billing_subscriptions(provider_id,account_id,plan_id,state) VALUES ($1,$2,$3,$4)',[created.id,actor.id,chosen,created.status]);
      return {keyId:this.provider.keys.keyId,subscriptionId:created.id};
    });
  }
  private async storeState(tx:DatabaseQuery,stored:Stored,fresh:z.infer<typeof subscription>){
    if(fresh.id!==stored.provider_id||fresh.plan_id!==stored.plan_id)throw unavailable();
    await tx.query(`UPDATE billing_subscriptions SET state=$2,last_checked_at=clock_timestamp(),next_check_at=clock_timestamp()+
      CASE WHEN $2='active' THEN interval '6 hours' ELSE interval '2 minutes' END WHERE provider_id=$1`,[stored.provider_id,fresh.status]);
  }
  private async sync(tx:DatabaseQuery,id:string){
    if(!this.provider)throw unavailable();
    const stored=(await tx.query<Stored>('SELECT * FROM billing_subscriptions WHERE provider_id=$1 FOR UPDATE',[id])).rows[0];
    if(!stored)return;
    let fresh=await this.provider.subscription(id);
    if(stored.cancellation_requested&&!terminal.includes(fresh.status))fresh=await this.provider.cancel(id);
    await this.storeState(tx,stored,fresh);
    for(const item of await this.provider.invoices(id)){
      if(item.status!=='paid'||item.currency!==membershipCurrency||item.amount_paid!==membershipAmount||!item.payment_id||!item.billing_start||!item.billing_end||!item.paid_at||item.billing_end<=item.billing_start)continue;
      const past=(await tx.query('SELECT payment_id FROM billing_payments WHERE payment_id=$1',[item.payment_id])).rows[0];
      if(past&&item.billing_end*1000<=Date.now())continue;
      const charge=await this.provider.payment(item.payment_id);
      if(charge.id!==item.payment_id||charge.amount!==membershipAmount||charge.currency!==membershipCurrency||!['captured','refunded'].includes(charge.status))continue;
      await tx.query(`INSERT INTO billing_payments(payment_id,invoice_id,provider_id,amount_minor,currency,period_start,period_end,paid_at,refunded)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(payment_id) DO UPDATE SET refunded=billing_payments.refunded OR EXCLUDED.refunded`,
      [item.payment_id,item.id,id,membershipAmount,membershipCurrency,epoch(item.billing_start),epoch(item.billing_end),epoch(item.paid_at),charge.status==='refunded'||charge.amount_refunded>=membershipAmount]);
    }
  }
  async refresh(actor:Actor,input?:unknown){
    const latest=await this.latest(this.db,actor.id);
    if(input!==undefined){
      const signed=z.object({razorpay_payment_id:payId,razorpay_subscription_id:subId,razorpay_signature:z.string()}).strict().parse(input);
      if(!this.provider||!latest||latest.provider_id!==signed.razorpay_subscription_id||!verified(this.provider.keys.keySecret,signed.razorpay_payment_id+'|'+latest.provider_id,signed.razorpay_signature))throw forbidden();
    }
    if(latest&&this.provider)await this.db.transaction(async tx=>{
      const row=(await tx.query<Stored>('SELECT * FROM billing_subscriptions WHERE provider_id=$1 FOR UPDATE',[latest.provider_id])).rows[0];
      if(!row.last_checked_at||row.last_checked_at.getTime()<=Date.now()-5000)await this.sync(tx,latest.provider_id);
    });
    return this.settings(actor);
  }
  async cancel(actor:Actor){
    await this.db.transaction(async tx=>{
      await tx.query('SELECT id FROM managed_accounts WHERE id=$1 FOR UPDATE',[actor.id]);
      const latest=await this.latest(tx,actor.id,true);
      if(latest&&!terminal.includes(latest.state))await tx.query('UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp() WHERE provider_id=$1',[latest.provider_id]);
    });
    return this.settings(actor);
  }
  async receipts(actor:Actor):Promise<BillingReceipt[]>{
    return (await this.db.query<BillingReceipt & Record<string,unknown>>(`SELECT p.invoice_id AS "invoiceId",p.payment_id AS "paymentId",p.amount_minor AS "amountMinor",p.currency,
      p.period_start AS "periodStart",p.period_end AS "periodEnd",p.paid_at AS "paidAt",p.refunded FROM billing_payments p JOIN billing_subscriptions s ON s.provider_id=p.provider_id
      WHERE s.account_id=$1 ORDER BY p.paid_at DESC LIMIT 120`,[actor.id])).rows;
  }
  async webhook(raw:unknown,signature:unknown,eventId:unknown){
    if(!this.provider)throw unavailable();
    if(!Buffer.isBuffer(raw)||!verified(this.provider.keys.webhookSecret,raw,signature))throw forbidden();
    const id=z.string().min(1).max(160).parse(eventId);
    const event=z.object({event:z.string().max(100),payload:z.object({subscription:z.object({entity:z.object({id:subId})}).optional(),
      payment:z.object({entity:z.object({id:payId})}).optional(),refund:z.object({entity:z.object({payment_id:payId})}).optional()})}).parse(JSON.parse(raw.toString('utf8')));
    const providerId=event.payload.subscription?.entity.id;
    const paymentId=event.payload.refund?.entity.payment_id||event.payload.payment?.entity.id;
    if(!providerId&&!paymentId)return {received:true};
    await this.db.query('INSERT INTO billing_webhooks(event_id,event_type,provider_id,payment_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',[id,event.event,providerId??null,paymentId??null]);
    return {received:true};
  }
  async process(){
    if(this.running||!this.provider)return;
    this.running=true;
    try{
      await this.db.transaction(async tx=>{
        if(!this.enabled(await this.policy(tx,'FOR SHARE')))await tx.query("UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp() WHERE NOT cancellation_requested AND state NOT IN ('cancelled','completed','expired')");
      });
      const events=(await this.db.query<Event>('SELECT * FROM billing_webhooks WHERE processed_at IS NULL AND next_attempt_at<=clock_timestamp() ORDER BY received_at LIMIT 15')).rows;
      for(const event of events){
        try{await this.db.transaction(async tx=>{
          const acquired=(await tx.query<Event>('SELECT * FROM billing_webhooks WHERE event_id=$1 AND processed_at IS NULL FOR UPDATE SKIP LOCKED',[event.event_id])).rows[0];
          if(!acquired)return;
          const fromPayment=event.payment_id?(await tx.query<{provider_id:string}>('SELECT provider_id FROM billing_payments WHERE payment_id=$1',[event.payment_id])).rows[0]?.provider_id:undefined;
          const id=event.provider_id||fromPayment;
          if(id)await this.sync(tx,id);
          if(event.payment_id&&event.event_type.startsWith('refund.')){
            const charge=await this.provider!.payment(event.payment_id);
            if(charge.status==='refunded'||charge.amount_refunded>=membershipAmount)await tx.query('UPDATE billing_payments SET refunded=true WHERE payment_id=$1',[event.payment_id]);
          }
          await tx.query('UPDATE billing_webhooks SET processed_at=clock_timestamp() WHERE event_id=$1',[event.event_id]);
        });}catch{await this.db.query("UPDATE billing_webhooks SET attempts=attempts+1,next_attempt_at=clock_timestamp()+interval '1 minute' WHERE event_id=$1",[event.event_id]);}
      }
      const due=(await this.db.query<{provider_id:string}>(`SELECT provider_id FROM billing_subscriptions WHERE state NOT IN ('cancelled','completed','expired') AND next_check_at<=clock_timestamp()
        ORDER BY cancellation_requested DESC,next_check_at LIMIT 15`)).rows;
      for(const row of due){
        try{await this.db.transaction(tx=>this.sync(tx,row.provider_id));}
        catch{await this.db.query("UPDATE billing_subscriptions SET next_check_at=clock_timestamp()+interval '1 minute' WHERE provider_id=$1",[row.provider_id]);}
      }
    }finally{this.running=false;}
  }
}
