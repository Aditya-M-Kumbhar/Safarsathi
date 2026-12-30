import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHmac} from 'node:crypto';
import {openDatabase,migrate} from './db.ts';
import {Billing,Razorpay} from './billing.ts';
import {Market} from './market.ts';
import {assess} from './screening.ts';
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
    await assert.rejects(community.bank(member,id,groupOwner.id),{status:403});
    assert.equal((await community.read(groupOwner,id)).earnings[0].earned,300);
    assert.equal((await community.bank(platform,id,groupOwner.id)).account,'123456789012');
    assert.ok(!(await db.query<{sealed:string}>('SELECT sealed FROM community_bank_details')).rows[0].sealed.includes('123456789012'));
    await community.write(member,id,{action:'chat',id:randomUUID(),body:'Hello community'});
    assert.equal((await community.read(groupOwner,id)).chat.length,1);
    await community.write(member,id,{action:'election-request',id:randomUUID()});
    assert.equal((await community.directory(platform))[0].requests,1);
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
    assert.equal((await community.read(platform,id)).earnings[0].collected,0);
    await assert.rejects(community.directory(member),{status:403});
    await community.write(platform,id,{action:'deduction',bps:1000});
    assert.equal((await community.read(member,id)).bps,1000);
    const market=new Market(db,key);
    await market.command(outsider,randomUUID(),'community/join',{id,proof:{code:'Synthetic-101',image:''}});
    await assert.rejects(market.proof(groupOwner,id,outsider.id),{status:403});
    assert.equal((await market.proof(member,id,outsider.id)).code,'Synthetic-101');
    await market.command(platform,randomUUID(),'community/approve',{id,member:outsider.id});
    await market.command(platform,randomUUID(),'community/suspend',{id,member:outsider.id});
    await assert.rejects(community.read(outsider,id),{status:403});
    const second=randomUUID();
    await db.query("INSERT INTO communities VALUES($1,'Second fixture','Campus','Synthetic group')",[second]);
    await db.query("INSERT INTO memberships VALUES($1,$2,'owner','approved'),($1,$3,'member','approved')",[second,groupOwner.id,member.id]);
    await db.query("INSERT INTO managed_driver_vehicles(actor_id,vehicle,plate,seat_limit,state) VALUES($1,'Synthetic car','TEST01',2,'pending')",[member.id]);
    const start=randomUUID(),end=randomUUID();
    await db.query("INSERT INTO meeting_points(id,label,lon,lat,source) VALUES($1,'Fixture pickup',73,18,'driver'),($2,'Fixture drop',74,18,'driver')",[start,end]);
    await db.query(`INSERT INTO managed_trips(id,driver_id,verification_revision,pickup_id,dropoff_id,departure,arrival,seats,route,community_id,state)
      SELECT gen_random_uuid(),$1,1,$2,$3,now()-interval '2 days',now()-interval '1 day',2,'{}',CASE WHEN n<=20 THEN $4::uuid END,'completed' FROM generate_series(1,60) n`,[member.id,start,end,id]);
    await db.query("INSERT INTO billing_upi_orders(order_id,account_id,payment_id,paid_at,period_start,period_end) VALUES('fixture-two',$1,'fixture-pay-two',now(),now(),now()+interval '40 days')",[member.id]);
    const report=await community.directory(platform);
    assert.equal(report.find(r=>r.id===id)?.revenue,2000);
    assert.equal(report.find(r=>r.id===second)?.revenue,1000);
    await db.query("UPDATE billing_upi_orders SET refunded_minor=101 WHERE order_id='fixture-two'");
    assert.equal((await community.directory(platform)).reduce((sum,r)=>sum+Number(r.revenue),0),2899);
    const rest=[second];
    for(let n=0;n<8;n++){
      const extra=randomUUID();
      await db.query("INSERT INTO communities VALUES($1,$2,'Campus','Synthetic community')",[extra,'Fixture '+n]);
      await db.query("INSERT INTO memberships VALUES($1,$2,'owner','approved'),($1,$3,'member','approved')",[extra,groupOwner.id,member.id]);
      rest.push(extra);
    }
    await db.query('UPDATE managed_trips SET community_id=$1',[id]);
    for(const extra of rest.slice(0,6))await db.query('UPDATE managed_trips SET community_id=$1 WHERE id=(SELECT id FROM managed_trips WHERE community_id=$2 LIMIT 1)',[extra,id]);
    await db.query("INSERT INTO billing_upi_orders(order_id,account_id,payment_id,paid_at,period_start,period_end) VALUES('fixture-three',$1,'fixture-pay-three',now(),now(),now()+interval '40 days')",[member.id]);
    const totals=await community.directory(platform);
    assert.equal(totals.find(r=>r.id===id)?.revenue,2700+1933);
    assert.equal(totals.reduce((sum,r)=>sum+Number(r.revenue),0),5899);
  }finally{await db.close();}
});

test('Stage 1 requires reliable holder text and one matching face',()=>{
  const check=(text:string,distance:number|null=0.3,confidence=95)=>assess('Fixture Driver',{lines:[{text,confidence}],distance,issue:null});
  assert.equal(check('Name: Driver Fixture').passed,true);
  for(const text of ['Father Name: Fixture Driver','Name: Other Person','Name: Fixture Driver Junior','Name: Fixture Fixture'])assert.equal(check(text).passed,false);
  assert.equal(check('Name: Fixture Driver',0.3,64).passed,false);
  assert.match(check('Name: Fixture Driver',null).detail,/clear face/);
  assert.match(check('Name: Fixture Driver',0.7).detail,/mismatch/);
  assert.equal(check('Name: Fixture Driver',0.47).passed,false);
  assert.equal(check('Name: Fixture Driver',0.47).faceResult,'uncertain');
  assert.equal(check('Name: Fixture Driver',0.3,60).nameResult,'uncertain');
  assert.equal(check('Name: Fixture Driver',0.7).faceResult,'flag');
  const mismatch={text:'Name: Different Person',confidence:97};
  assert.equal(assess('Fixture Driver',{lines:[mismatch,mismatch],distance:0.3,issue:null}).nameResult,'flag');
  assert.equal(check('Name: Fixture Driver',null).faceResult,'uncertain');
});
