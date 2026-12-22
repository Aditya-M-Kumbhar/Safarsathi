import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { openDatabase,migrate } from './db.ts';
import { Billing,Razorpay } from './billing.ts';
import { verifiedGoogleOwner } from './owners.ts';
import { DriverOperations } from './drivers.ts';
import { SafetyOperations } from './safety.ts';
import type { Actor } from '../../packages/contracts/index.ts';

test('owner recognition requires verified Google identity and matching signed email',()=>{
  for(const email of ['ridensyncofficial@gmail.com','adityamkumbharofficial@gmail.com']){
    const record={email,email_confirmed_at:new Date().toISOString(),identities:[{provider:'google',identity_data:{email,email_verified:true}}]};
    assert.equal(verifiedGoogleOwner(record,email),email);
    assert.equal(verifiedGoogleOwner(record,'different@example.com'),null);
    assert.equal(verifiedGoogleOwner({...record,email_confirmed_at:null},email),null);
    assert.equal(verifiedGoogleOwner({...record,identities:[{provider:'email',identity_data:{email,email_verified:true}}]},email),null);
    assert.equal(verifiedGoogleOwner({...record,identities:[{provider:'google',identity_data:{email,email_verified:false}}]},email),null);
  }
  assert.equal(verifiedGoogleOwner({email:'ordinary@example.com'},'ordinary@example.com'),null);
});

test('subscription switch, checkout, confirmed invoices, refunds and cancellation are durable and access-controlled',async()=>{
  const db=await openDatabase();
  try{
    await migrate(db);
    const admin:Actor={id:randomUUID(),name:'Synthetic administrator',verified:false,owner:true,assurance:'aal1'};
    const member:Actor={id:randomUUID(),name:'Synthetic member',verified:false,assurance:'aal1'};
    for(const person of [admin,member]){
      await db.query('INSERT INTO people(id,name,verified) VALUES ($1,$2,false)',[person.id,person.name]);
      await db.query('INSERT INTO managed_accounts(id) VALUES ($1)',[person.id]);
    }
    let state='created',creates=0,cancels=0,paid=false,refunded=false;
    const now=Math.floor(Date.now()/1000),plan={id:'plan_demo1',period:'monthly',interval:1,item:{amount:3000,currency:'INR'}};
    const sub=()=>({id:'sub_demo1',plan_id:plan.id,status:state,quantity:1});
    const provider:typeof fetch=async(input,options)=>{
      const url=new URL(String(input)),method=options?.method;
      if(url.pathname==='/v1/plans'&&method==='POST'){
        const body=JSON.parse(String(options?.body));assert.equal(body.item.amount,3000);assert.equal(body.period,'monthly');return Response.json(plan);
      }
      if(url.pathname==='/v1/plans/'+plan.id)return Response.json(plan);
      if(url.pathname==='/v1/subscriptions'&&method==='POST'){creates++;assert.equal(JSON.parse(String(options?.body)).notes.ridensync_account_id,member.id);return Response.json(sub());}
      if(url.pathname==='/v1/subscriptions/sub_demo1')return Response.json(sub());
      if(url.pathname==='/v1/subscriptions/sub_demo1/cancel'){cancels++;state='cancelled';return Response.json(sub());}
      if(url.pathname==='/v1/invoices')return Response.json({items:paid?[{id:'inv_demo1',status:'paid',payment_id:'pay_demo1',amount_paid:3000,currency:'INR',billing_start:now-10,billing_end:now+30*86400,paid_at:now}]:[]});
      if(url.pathname==='/v1/payments/pay_demo1')return Response.json({id:'pay_demo1',amount:3000,currency:'INR',status:refunded?'refunded':'captured',amount_refunded:refunded?3000:0});
      return new Response(null,{status:404});
    };
    const keys={keyId:'rzp_live_fixture',keySecret:'synthetic-key',webhookSecret:'synthetic-webhook'};
    const billing=new Billing(db,new Razorpay(keys,provider));
    const drivers=new DriverOperations(db),safety=new SafetyOperations(db);
    const adminDrivers=await drivers.settings(admin),adminSafety=await safety.settings(admin);
    assert.equal(adminDrivers.canOperate,true);assert.equal(adminDrivers.canReview,true);
    assert.equal(adminSafety.canConfigure,true);assert.equal(adminSafety.canReview,true);
    assert.equal((await drivers.settings(member)).canOperate,false);
    assert.equal((await safety.settings(member)).canConfigure,false);
    assert.equal((await billing.settings(admin)).admin?.canManage,true);
    assert.equal((await billing.settings(member)).enabled,false);
    await billing.requireMembership(member);
    await assert.rejects(billing.checkout(member,{accepted:true}),{status:503});
    await assert.rejects(billing.setEnabled(member,{enabled:true}),{status:403});
    await assert.rejects(billing.setEnabled({...member,assurance:'aal2'},{enabled:true}),{status:403});
    await assert.rejects(new Billing(db,null).setEnabled(admin,{enabled:true}),{status:503});
    await billing.setMethods(admin,{mode:"autopay"});
    await billing.setEnabled(admin,{enabled:true});
    await assert.rejects(billing.requireMembership(member),{status:402});
    await billing.requireMembership(admin);
    await assert.rejects(billing.checkout(member,{}));
    const checkouts=await Promise.all([billing.checkout(member,{accepted:true}),billing.checkout(member,{accepted:true})]);
    assert.equal(checkouts[0].subscriptionId,checkouts[1].subscriptionId);assert.equal(creates,1);
    assert.equal((await billing.settings(member)).entitled,false);
    await assert.rejects(billing.refresh(member,{razorpay_payment_id:'pay_demo1',razorpay_subscription_id:'sub_demo1',razorpay_signature:'0'.repeat(64)}),{status:403});
    const event=Buffer.from(JSON.stringify({event:'subscription.charged',payload:{subscription:{entity:{id:'sub_demo1'}},payment:{entity:{id:'pay_demo1'}}}}));
    const signature=createHmac('sha256',keys.webhookSecret).update(event).digest('hex');
    await assert.rejects(billing.webhook(event,'0'.repeat(64),'event1'),{status:403});
    paid=true;state='active';
    await Promise.all([billing.webhook(event,signature,'event1'),billing.webhook(event,signature,'event1')]);
    await billing.process();
    assert.equal((await billing.settings(member)).entitled,true);
    await billing.requireMembership(member);
    assert.equal((await billing.receipts(member)).length,1);
    assert.equal((await billing.receipts(admin)).length,0);
    await assert.rejects(billing.checkout(member,{accepted:true}),{status:409});
    refunded=true;
    const refund=Buffer.from(JSON.stringify({event:'refund.processed',payload:{refund:{entity:{payment_id:'pay_demo1'}}}}));
    await billing.webhook(refund,createHmac('sha256',keys.webhookSecret).update(refund).digest('hex'),'event2');
    await billing.process();
    assert.equal((await billing.receipts(member))[0].refunded,true);
    await assert.rejects(billing.requireMembership(member),{status:402});
    await billing.setEnabled(admin,{enabled:false});
    await billing.requireMembership(member);
    await billing.process();
    assert.equal(cancels,1);assert.equal((await billing.settings(member)).subscription?.state,'cancelled');
    const fromCode=new Billing(db,new Razorpay(keys,provider),true);await fromCode.initialize();
    assert.equal((await fromCode.settings(member)).enabled,true);
    await fromCode.setEnabled(admin,{enabled:false});await fromCode.initialize();
    assert.equal((await fromCode.settings(member)).enabled,false);
  }finally{await db.close();}
});
