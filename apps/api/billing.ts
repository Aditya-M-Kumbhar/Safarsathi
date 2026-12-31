import {quote} from './local-prices.ts';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Database, DatabaseQuery } from './db.ts';
import type { Actor } from '../../packages/contracts/index.ts';
import { membershipAmount, membershipCurrency, membershipCycles, oneTimeMembershipDays, renewalGraceDays, type BillingCheckout, type BillingReceipt, type BillingStatus } from '../../packages/contracts/billing.ts';
import { DomainError } from './market.ts';

type Keys = { keyId:string; keySecret:string; webhookSecret:string };
const providerId = (prefix:string) => z.string().regex(new RegExp('^'+prefix+'_[A-Za-z0-9]+$')).max(80);
const subId = providerId('sub');
const payId = providerId('pay');
const planId = providerId('plan');
const orderId=providerId('order');
const paymentMode=z.enum(['upi','autopay','both']);
const status = z.enum(['created','authenticated','active','pending','halted','paused','cancelled','completed','expired']);
const terminal = ['cancelled','completed','expired'];
const subscription = z.object({id:subId,plan_id:planId,status,quantity:z.literal(1)});
const plan = z.object({id:planId,period:z.literal('monthly'),interval:z.literal(1),item:z.object({amount:z.literal(membershipAmount),currency:z.literal(membershipCurrency)})});
const invoice = z.object({id:providerId('inv'),status:z.string(),payment_id:payId.nullable().optional(),amount_paid:z.number().int(),currency:z.string(),
  billing_start:z.number().int().nullable().optional(),billing_end:z.number().int().nullable().optional(),paid_at:z.number().int().nullable().optional()});
const payment = z.object({id:payId,amount:z.number().int(),currency:z.string(),status:z.string(),amount_refunded:z.number().int().default(0),
  base_amount:z.number().int().positive().optional(),base_currency:z.string().optional(),order_id:orderId.nullable().optional(),method:z.string().optional(),created_at:z.number().int().optional()});
const order=z.object({id:orderId,amount:z.number().int(),currency:z.string(),status:z.string()});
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
  async createOrder(receipt:string,price:{amount:number;currency:string}){
    return order.parse(await this.call('orders',{...price,receipt,partial_payment:false}));
  }
  async orderPayments(id:string){
    return z.object({items:z.array(payment)}).parse(await this.call('orders/'+orderId.parse(id)+'/payments')).items;
  }
}

type Policy = { enabled:boolean|null; plan_id:string|null;payment_mode:z.infer<typeof paymentMode> } & Record<string,unknown>;
type Stored = { provider_id:string; account_id:string;plan_id:string;state:string;cancellation_requested:boolean;last_checked_at:Date|null;next_check_at:Date;community_id:string|null } & Record<string,unknown>;
type UpiOrder={currency?:string;amount_minor?:number;order_id:string;account_id:string;community_id:string|null;payment_id:string|null;created_at:Date} & Record<string,unknown>;
type Event = { event_id:string;event_type:string;provider_id:string|null;payment_id:string|null;attempts:number } & Record<string,unknown>;

const subscriptionOrder='ORDER BY created_at DESC,provider_id DESC LIMIT 1';
const upiPeriods='SELECT period_start,period_end FROM billing_upi_orders WHERE account_id=$1 AND payment_id IS NOT NULL AND NOT refunded';
const currentMembershipEnd=`SELECT max(period_end) FROM (
  SELECT p.period_start,p.period_end FROM billing_payments p JOIN billing_subscriptions s ON s.provider_id=p.provider_id WHERE s.account_id=$1 AND NOT p.refunded
  UNION ALL ${upiPeriods}
) paid WHERE period_start<=clock_timestamp() AND period_end>clock_timestamp()`;

export class Billing {
  private running=false;
  constructor(private readonly db:Database,private readonly provider:Razorpay|null,private readonly defaultEnabled=false) {}
  private get configured(){return Boolean(this.provider?.keys.keyId.startsWith('rzp_live_'));}
  private async policy(db:DatabaseQuery=this.db,lock='' ){
    return (await db.query<Policy>('SELECT enabled,plan_id,payment_mode FROM billing_policy WHERE singleton '+lock)).rows[0];
  }
  private enabled(policy:Policy){return this.configured && (policy.enabled??this.defaultEnabled);}
  async initialize(){
    await this.db.transaction(async tx=>{
      const current=(await tx.query<Policy & {deployment_enabled:boolean}>('SELECT * FROM billing_policy WHERE singleton FOR UPDATE')).rows[0];
      if(current.deployment_enabled===this.defaultEnabled)return;
      if(this.defaultEnabled&&current.payment_mode!=='upi')await this.ensurePlan(tx,current);
      await tx.query('UPDATE billing_policy SET enabled=NULL,deployment_enabled=$1 WHERE singleton',[this.defaultEnabled]);
    });
  }
  private async latest(db:DatabaseQuery,account:string,lock=false){
    return (await db.query<Stored>(`SELECT * FROM billing_subscriptions WHERE account_id=$1 ${subscriptionOrder}${lock?' FOR UPDATE':''}`,[account])).rows[0];
  }
  private async paidUntil(db:DatabaseQuery,account:string){
    return (await db.query<{until:Date|null}>(`SELECT (${currentMembershipEnd}) AS until`,[account])).rows[0].until;
  }
  async settings(actor:Actor|null):Promise<BillingStatus>{
    if(!actor){
      const policy=await this.policy();
      return {enabled:this.enabled(policy),paymentMode:policy.payment_mode,entitled:false,paidUntil:null,renewalEnd:null,subscription:null};
    }
    const {rows:[status]}=await this.db.query<Policy & {until:Date|null; ending:Date|null; state:string|null; cancellation_requested:boolean|null; pending:number}>(
      `SELECT policy.enabled,policy.plan_id,policy.payment_mode,latest.state,latest.cancellation_requested,
        (${currentMembershipEnd}) AS until,(SELECT max(period_end) FROM (${upiPeriods}) passes) AS ending,
        CASE WHEN $2::boolean THEN (SELECT count(*)::int FROM billing_subscriptions
          WHERE cancellation_requested AND state NOT IN ('cancelled','completed','expired')) ELSE 0 END AS pending
      FROM billing_policy policy LEFT JOIN LATERAL (
        SELECT state,cancellation_requested FROM billing_subscriptions WHERE account_id=$1 ${subscriptionOrder}
      ) latest ON true WHERE policy.singleton`,[actor.id,Boolean(actor.owner)]);
    const {until,ending,state,cancellation_requested}=status;
    return {enabled:this.enabled(status),paymentMode:status.payment_mode,entitled:Boolean(actor.owner||until),paidUntil:until?.toISOString()??null,
      renewalEnd:ending&&(!until||+ending===+until)?ending.toISOString():null,
      subscription:state?{state,cancellationRequested:Boolean(cancellation_requested)}:null,
      ...(actor.owner?{admin:{configured:this.configured,canManage:true,pendingCancellations:status.pending}}:{})};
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
    if(!actor.owner)throw forbidden();
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(input);
    await this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR UPDATE');
      if(enabled){if(!this.configured)throw unavailable();if(policy.payment_mode!=='upi')await this.ensurePlan(tx,policy);}
      await tx.query('UPDATE billing_policy SET enabled=$1 WHERE singleton',[enabled]);
      if(!enabled)await tx.query("UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp() WHERE state NOT IN ('cancelled','completed','expired')");
      await tx.query('INSERT INTO operational_audit(id,actor_id,action,reason) VALUES ($1,$2,$3,$4)',[randomUUID(),actor.id,'billing_availability',enabled?'enabled':'disabled']);
    });
    return this.settings(actor);
  }
  async setMethods(actor:Actor,input:unknown){
    if(!actor.owner)throw forbidden();
    const {mode}=z.object({mode:paymentMode}).strict().parse(input);
    await this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR UPDATE');
      if(mode!=='upi'&&this.enabled(policy))await this.ensurePlan(tx,policy);
      await tx.query('UPDATE billing_policy SET payment_mode=$1 WHERE singleton',[mode]);
      if(mode==='upi')await tx.query("UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp() WHERE state NOT IN ('cancelled','completed','expired')");
      await tx.query('INSERT INTO operational_audit(id,actor_id,action,reason) VALUES ($1,$2,$3,$4)',[randomUUID(),actor.id,'billing_payment_mode',mode]);
    });
    return this.settings(actor);
  }
  private async community(tx:DatabaseQuery,actor:Actor,id:string|undefined|null){
    if(!id)return null;
    if(!(await tx.query("SELECT 1 FROM memberships WHERE community_id=$1 AND actor_id=$2 AND status='approved'",[id,actor.id])).rows.length)throw forbidden();
    return id;
  }
  private async communityAdmin(tx:DatabaseQuery,id:string|null){
    if(!id)return null;
    return (await tx.query<{actor_id:string}>("SELECT actor_id FROM memberships WHERE community_id=$1 AND role='owner' AND status='approved'",[id])).rows[0]?.actor_id??null;
  }
  async checkout(actor:Actor,input:unknown,country="in"):Promise<BillingCheckout>{
    const value=z.object({price:z.object({currency:z.string(),amount:z.number().int()}).optional(),accepted:z.literal(true),method:z.enum(['upi','autopay']).optional(),communityId:z.uuid().nullable().optional()}).strict().parse(input);
    if(actor.owner)throw new DomainError(409,'OWNER_ACCESS','Your administrator account already has access.');
    const initial=await this.policy();
    const method=value.method??(initial.payment_mode==='autopay'?'autopay':'upi');
    if(country!=='in'&&initial.payment_mode==='autopay')throw unavailable();
    if(!this.enabled(initial)||(initial.payment_mode!=='both'&&initial.payment_mode!==method))throw unavailable();
    const price=await quote(country);
    if((country!=='in'&&!value.price)||(value.price&&(price.currency!==value.price.currency||price.amount!==value.price.amount)))
      throw new DomainError(409,'PRICE_CHANGED','Refresh and review the updated price before paying.');
    if(method==='upi')return this.checkoutUpi(actor,price,value.communityId);
    if(country!=='in')throw unavailable();
    if(this.enabled(initial)&&!initial.plan_id)await this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR UPDATE');
      if(this.enabled(policy)&&!policy.plan_id)await this.ensurePlan(tx,policy);
    });
    return this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR SHARE');
      if(!this.enabled(policy)||policy.payment_mode==='upi'||!this.provider||!policy.plan_id)throw unavailable();
      await tx.query('SELECT id FROM managed_accounts WHERE id=$1 FOR UPDATE',[actor.id]);
      const community=await this.community(tx,actor,value.communityId);
      if(await this.paidUntil(tx,actor.id))throw new DomainError(409,'ALREADY_SUBSCRIBED','Your membership is already active.');
      const existing=await this.latest(tx,actor.id,true);
      if(existing&&!terminal.includes(existing.state)){
        const fresh=await this.provider.subscription(existing.provider_id);
        await this.storeState(tx,existing,fresh);
        if(!terminal.includes(fresh.status)){
          if(fresh.status!=='created'||existing.cancellation_requested)throw new DomainError(409,'SUBSCRIPTION_PENDING','Check your existing subscription or cancel its renewal before starting a new one.');

          if(existing.community_id!==community)throw new DomainError(409,'SUBSCRIPTION_PENDING','Complete or cancel the existing membership checkout first.');
          return {keyId:this.provider.keys.keyId,subscriptionId:existing.provider_id,method:'autopay' as const};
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
      await tx.query('INSERT INTO billing_subscriptions(provider_id,account_id,plan_id,state,community_id) VALUES ($1,$2,$3,$4,$5)',[created.id,actor.id,chosen,created.status,community]);
      return {keyId:this.provider.keys.keyId,subscriptionId:created.id,method:'autopay' as const};
    });
  }
  private async checkoutUpi(actor:Actor,price:{amount:number;currency:string},communityId?:string|null):Promise<BillingCheckout>{
    const result=await this.db.transaction(async tx=>{
      const policy=await this.policy(tx,'FOR SHARE');
      if(!this.enabled(policy)||policy.payment_mode==='autopay'||!this.provider)throw unavailable();
      await tx.query('SELECT id FROM managed_accounts WHERE id=$1 FOR UPDATE',[actor.id]);
      const community=await this.community(tx,actor,communityId);
      const current=await this.latest(tx,actor.id,true);
      if(current&&!terminal.includes(current.state)&&!current.cancellation_requested&&current.state!=='created')
        throw new DomainError(409,'SUBSCRIPTION_PENDING','Cancel the existing AutoPay renewal before switching to one-time UPI.');
      const existing=(await tx.query<UpiOrder>(`SELECT * FROM billing_upi_orders WHERE account_id=$1 AND payment_id IS NULL
        AND created_at>clock_timestamp()-interval '1 day' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,[actor.id])).rows[0];
      if(existing){
        await this.syncUpi(tx,existing);
        const after=await this.paidUntil(tx,actor.id);
        if(after&&after.getTime()>Date.now()+renewalGraceDays*86400000)return null;
        const fresh=(await tx.query('SELECT payment_id FROM billing_upi_orders WHERE order_id=$1',[existing.order_id])).rows[0];
        if(!fresh.payment_id){
          if((existing.currency??"INR")!==price.currency||(existing.amount_minor??3000)!==price.amount)throw new DomainError(409,"PRICE_CHANGED","A previous checkout is still pending in another price tier.");
          if(existing.community_id!==community)throw new DomainError(409,'CHECKOUT_PENDING','Resume the pending payment with its original community.');
          return {keyId:this.provider.keys.keyId,orderId:existing.order_id,method:'upi' as const};
        }
      }
      const paid=await this.paidUntil(tx,actor.id);
      if(paid&&paid.getTime()>Date.now()+renewalGraceDays*86400000)throw new DomainError(409,'ALREADY_SUBSCRIBED','Your membership is already active.');
      const recent=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM billing_upi_orders WHERE account_id=$1 AND created_at>clock_timestamp()-interval '1 day'",[actor.id])).rows[0].count;
      if(recent>=5)throw new DomainError(429,'CHECKOUT_LIMIT','Too many payment attempts. Try again tomorrow.');
      const created=await this.provider.createOrder(randomUUID(),price);
      if(created.amount!==price.amount||created.currency!==price.currency)throw unavailable();
      if(price.currency!=='INR')await tx.query('INSERT INTO billing_upi_orders(order_id,account_id,community_id,currency,amount_minor) VALUES($1,$2,$3,$4,$5)',[created.id,actor.id,community,price.currency,price.amount]);
      else await tx.query('INSERT INTO billing_upi_orders(order_id,account_id,community_id) VALUES($1,$2,$3)',[created.id,actor.id,community]);
      return {keyId:this.provider.keys.keyId,orderId:created.id,method:'upi' as const};
    });
    if(!result)throw new DomainError(409,'ALREADY_SUBSCRIBED','Your membership is already active.');
    return result;
  }
  private async syncUpi(tx:DatabaseQuery,stored:UpiOrder,provided?:z.infer<typeof payment>){
    if(!this.provider)return;
    const payments=provided?[provided]:await this.provider.orderPayments(stored.order_id);
    for(const charge of payments){
      if(charge.order_id!==stored.order_id||charge.amount!==(stored.amount_minor??membershipAmount)||charge.currency!==(stored.currency??membershipCurrency)||!['captured','refunded'].includes(charge.status))continue;
      if(stored.payment_id&&stored.payment_id!==charge.id)continue;
      const refunded=charge.status==='refunded'||charge.amount_refunded>=charge.amount;
      if(charge.currency!=='INR'){
        if(charge.base_currency!=='INR'||!charge.base_amount)throw unavailable();
        await tx.query('UPDATE billing_upi_orders SET base_inr_minor=coalesce(base_inr_minor,$2) WHERE order_id=$1',[stored.order_id,charge.base_amount]);
      }
      const beneficiary=await this.communityAdmin(tx,stored.community_id);
      const previous=await this.paidUntil(tx,stored.account_id);
      const until=previous&&+previous>Date.now()+renewalGraceDays*86400000?previous:null;
      await tx.query(`UPDATE billing_upi_orders SET payment_id=$2,paid_at=coalesce(paid_at,$3),period_start=coalesce(period_start,clock_timestamp()),
        period_end=coalesce(period_end,greatest(clock_timestamp(),coalesce($8::timestamptz,clock_timestamp()))+($4::int*interval '1 day')),refunded=refunded OR $5,refunded_minor=greatest(refunded_minor,$7),community_admin_id=CASE WHEN payment_id IS NULL THEN $6 ELSE community_admin_id END
        WHERE order_id=$1 AND (payment_id IS NULL OR payment_id=$2)`,[stored.order_id,charge.id,charge.created_at?epoch(charge.created_at):new Date(),oneTimeMembershipDays+renewalGraceDays,refunded,beneficiary,refunded?charge.amount:Math.min(charge.amount,Math.max(0,charge.amount_refunded)),until]);
      return;
    }
    await tx.query("UPDATE billing_upi_orders SET next_check_at=clock_timestamp()+interval '2 minutes' WHERE order_id=$1",[stored.order_id]);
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
      await tx.query(`INSERT INTO billing_payments(payment_id,invoice_id,provider_id,amount_minor,currency,period_start,period_end,paid_at,refunded,community_id,community_admin_id,refunded_minor)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(payment_id) DO UPDATE SET refunded=billing_payments.refunded OR EXCLUDED.refunded,refunded_minor=greatest(billing_payments.refunded_minor,EXCLUDED.refunded_minor)`,
      [item.payment_id,item.id,id,membershipAmount,membershipCurrency,epoch(item.billing_start),epoch(item.billing_end),epoch(item.paid_at),charge.status==='refunded'||charge.amount_refunded>=membershipAmount,stored.community_id,await this.communityAdmin(tx,stored.community_id),charge.status==='refunded'?membershipAmount:Math.min(membershipAmount,Math.max(0,charge.amount_refunded))]);
    }
  }
  async refresh(actor:Actor,input?:unknown){
    if(input&&typeof input==='object'&&'razorpay_order_id' in input){
      const signed=z.object({razorpay_payment_id:payId,razorpay_order_id:orderId,razorpay_signature:z.string()}).strict().parse(input);
      if(!this.provider||!verified(this.provider.keys.keySecret,signed.razorpay_order_id+'|'+signed.razorpay_payment_id,signed.razorpay_signature))throw forbidden();
      await this.db.transaction(async tx=>{
        const stored=(await tx.query<UpiOrder>('SELECT * FROM billing_upi_orders WHERE order_id=$1 AND account_id=$2 FOR UPDATE',[signed.razorpay_order_id,actor.id])).rows[0];
        if(!stored)throw forbidden();
        await this.syncUpi(tx,stored,await this.provider!.payment(signed.razorpay_payment_id));
      });
      return this.settings(actor);
    }
    const latest=await this.latest(this.db,actor.id);
    if(input!==undefined){
      const signed=z.object({razorpay_payment_id:payId,razorpay_subscription_id:subId,razorpay_signature:z.string()}).strict().parse(input);
      if(!this.provider||!latest||latest.provider_id!==signed.razorpay_subscription_id||!verified(this.provider.keys.keySecret,signed.razorpay_payment_id+'|'+latest.provider_id,signed.razorpay_signature))throw forbidden();
    }
    if(latest&&this.provider)await this.db.transaction(async tx=>{
      const row=(await tx.query<Stored>('SELECT * FROM billing_subscriptions WHERE provider_id=$1 FOR UPDATE',[latest.provider_id])).rows[0];
      if(!row.last_checked_at||row.last_checked_at.getTime()<=Date.now()-5000)await this.sync(tx,latest.provider_id);
    });
    if(input===undefined&&this.provider)await this.db.transaction(async tx=>{
      const pending=(await tx.query<UpiOrder>("SELECT * FROM billing_upi_orders WHERE account_id=$1 AND payment_id IS NULL AND created_at>clock_timestamp()-interval '2 days' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[actor.id])).rows[0];
      if(pending)await this.syncUpi(tx,pending);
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
    return (await this.db.query<BillingReceipt & Record<string,unknown>>(`SELECT * FROM (SELECT p.invoice_id AS "invoiceId",p.payment_id AS "paymentId",p.amount_minor AS "amountMinor",p.currency,
      p.period_start AS "periodStart",p.period_end AS "periodEnd",p.paid_at AS "paidAt",p.refunded FROM billing_payments p JOIN billing_subscriptions s ON s.provider_id=p.provider_id
      WHERE s.account_id=$1 UNION ALL SELECT order_id,payment_id,coalesce((to_jsonb(u)->>'amount_minor')::int,3000),coalesce(to_jsonb(u)->>'currency','INR'),period_start,period_end,paid_at,refunded FROM billing_upi_orders u WHERE account_id=$1 AND payment_id IS NOT NULL)
      receipts ORDER BY "paidAt" DESC LIMIT 120`,[actor.id])).rows;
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
        const policy=await this.policy(tx,'FOR SHARE');
        if(!this.enabled(policy)||policy.payment_mode==='upi')await tx.query("UPDATE billing_subscriptions SET cancellation_requested=true,next_check_at=clock_timestamp() WHERE NOT cancellation_requested AND state NOT IN ('cancelled','completed','expired')");
      });
      const events=(await this.db.query<Event>('SELECT * FROM billing_webhooks WHERE processed_at IS NULL AND next_attempt_at<=clock_timestamp() ORDER BY received_at LIMIT 15')).rows;
      for(const event of events){
        try{await this.db.transaction(async tx=>{
          const acquired=(await tx.query<Event>('SELECT * FROM billing_webhooks WHERE event_id=$1 AND processed_at IS NULL FOR UPDATE SKIP LOCKED',[event.event_id])).rows[0];
          if(!acquired)return;
          const fromPayment=event.payment_id?(await tx.query<{provider_id:string}>('SELECT provider_id FROM billing_payments WHERE payment_id=$1',[event.payment_id])).rows[0]?.provider_id:undefined;
          const id=event.provider_id||fromPayment;
          if(id)await this.sync(tx,id);
          if(event.payment_id&&!id){
            const charge=await this.provider!.payment(event.payment_id);
            if(charge.order_id){
              const stored=(await tx.query<UpiOrder>('SELECT * FROM billing_upi_orders WHERE order_id=$1 FOR UPDATE',[charge.order_id])).rows[0];
              if(stored)await this.syncUpi(tx,stored,charge);
            }
          }
          if(event.payment_id&&event.event_type.startsWith('refund.')){
            const charge=await this.provider!.payment(event.payment_id);
            await tx.query('UPDATE billing_payments SET refunded=refunded OR $2,refunded_minor=greatest(refunded_minor,$3) WHERE payment_id=$1',[event.payment_id,charge.status==='refunded'||charge.amount_refunded>=membershipAmount,charge.status==='refunded'?membershipAmount:Math.min(membershipAmount,Math.max(0,charge.amount_refunded))]);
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
      const orders=(await this.db.query<{order_id:string}>(`SELECT order_id FROM billing_upi_orders WHERE payment_id IS NULL AND
        created_at>clock_timestamp()-interval '2 days' AND next_check_at<=clock_timestamp() ORDER BY next_check_at LIMIT 15`)).rows;
      for(const row of orders){try{await this.db.transaction(async tx=>{
        const stored=(await tx.query<UpiOrder>('SELECT * FROM billing_upi_orders WHERE order_id=$1 FOR UPDATE',[row.order_id])).rows[0];
        if(stored&&!stored.payment_id)await this.syncUpi(tx,stored);
      });}catch{await this.db.query("UPDATE billing_upi_orders SET next_check_at=clock_timestamp()+interval '2 minutes' WHERE order_id=$1",[row.order_id]);}}
    }finally{this.running=false;}
  }
}
