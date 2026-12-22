import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {openDatabase,migrate} from './db.ts';
import {Billing,Razorpay} from './billing.ts';
import {CommunityOperations} from './community-operations.ts';
import type {Actor} from '../../packages/contracts/index.ts';

test('one-time UPI grant, community attribution, access, election and encrypted payout details',async()=>{
  const db=await openDatabase();
  try{
    await migrate(db);
    const platform:Actor={id:randomUUID(),name:'Fixture platform owner',verified:false,owner:true};
    const groupOwner:Actor={id:randomUUID(),name:'Fixture community owner',verified:true};
    const member:Actor={id:randomUUID(),name:'Fixture member',verified:true};
    const outsider:Actor={id:randomUUID(),name:'Fixture outsider',verified:false};
    for(const actor of [platform,groupOwner,member,outsider]){
      await db.query('INSERT INTO people(id,name,verified) VALUES($1,$2,$3)',[actor.id,actor.name,actor.verified]);
      await db.query('INSERT INTO managed_accounts(id) VALUES($1)',[actor.id]);
    }
    const id=randomUUID();
    await db.query("INSERT INTO communities VALUES($1,'Fixture community','Campus','Fixture description')",[id]);
    await db.query("INSERT INTO memberships(community_id,actor_id,role,status) VALUES($1,$2,'owner','approved'),($1,$3,'member','approved')",[id,groupOwner.id,member.id]);
    let captured=false,refunded=false,orders=0;
    const charge=()=>({id:'pay_fixture',order_id:'order_fixture',amount:3000,currency:'INR',method:'upi',status:refunded?'refunded':captured?'captured':'created',amount_refunded:refunded?3000:0});
    const provider:typeof fetch=async(input,options)=>{
      const path=new URL(String(input)).pathname;
      if(path==='/v1/orders'&&options?.method==='POST'){orders++;return Response.json({id:'order_fixture',amount:3000,currency:'INR',status:'created'});}
      if(path==='/v1/orders/order_fixture/payments')return Response.json({items:captured?[charge()]:[]});
      if(path==='/v1/payments/pay_fixture')return Response.json(charge());
      return new Response(null,{status:404});
    };
    const key='synthetic-key';
    const billing=new Billing(db,new Razorpay({keyId:'rzp_live_fixture',keySecret:key,webhookSecret:'synthetic-webhook'},provider));
    assert.equal((await billing.settings(member)).paymentMode,'upi');
    await billing.setEnabled(platform,{enabled:true});
    await assert.rejects(billing.checkout(outsider,{accepted:true,method:'upi',communityId:id}),{status:403});
    const result=await billing.checkout(member,{accepted:true,method:'upi',communityId:id});
    assert.equal(result.orderId,'order_fixture');
    await billing.checkout(member,{accepted:true,method:'upi',communityId:id});
    assert.equal(orders,1);
    await assert.rejects(billing.requireMembership(member),{status:402});
    const signed={razorpay_order_id:'order_fixture',razorpay_payment_id:'pay_fixture',razorpay_signature:createHmac('sha256',key).update('order_fixture|pay_fixture').digest('hex')};
    await assert.rejects(billing.refresh(outsider,signed),{status:403});
    captured=true;
    const state=await billing.refresh(member,signed);
    assert.equal(state.entitled,true);
    assert.ok(Math.abs(new Date(state.paidUntil!).getTime()-Date.now()-40*86400000)<5000);
    await billing.refresh(member,signed);
    assert.equal((await billing.receipts(member)).length,1);
    const community=new CommunityOperations(db,'synthetic-encryption-key');
    await assert.rejects(community.read(outsider,id),{status:403});
    await community.write(groupOwner,id,{action:'bank',account:'123456789012',ifsc:'ABCD0123456'});
    assert.equal((await community.read(member,id)).banks.length,0);
    assert.equal((await community.read(groupOwner,id)).earnings[0].earned,300);
    assert.equal((await community.read(platform,id)).banks[0].account,'123456789012');
    assert.ok(!(await db.query<{sealed:string}>('SELECT sealed FROM community_bank_details')).rows[0].sealed.includes('123456789012'));
    await community.write(member,id,{action:'chat',id:randomUUID(),body:'Hello community'});
    assert.equal((await community.read(groupOwner,id)).chat.length,1);
    await community.write(platform,id,{action:'poll',question:'Choose an administrator',candidates:[groupOwner.id,member.id]});
    const poll=(await community.read(member,id)).poll!;
    await community.write(member,id,{action:'vote',poll:poll.id,candidate:member.id});
    assert.equal((await community.read(platform,id)).poll!.options.find(option=>option.candidate_id===member.id)?.votes,1);
    await community.write(platform,id,{action:'close',poll:poll.id});
    await community.write(platform,id,{action:'transfer',member:member.id});
    assert.equal((await community.read(platform,id)).earnings[0].id,groupOwner.id);
    await community.write(platform,id,{action:'payout',beneficiary:groupOwner.id,gross:300,tax:30,reference:'fixture transfer'});
    await assert.rejects(community.write(platform,id,{action:'payout',beneficiary:groupOwner.id,gross:1,tax:0,reference:'duplicate'}),{status:409});
    refunded=true;await billing.refresh(member,signed);
    assert.equal((await billing.settings(member)).entitled,false);
  }finally{await db.close();}
});
