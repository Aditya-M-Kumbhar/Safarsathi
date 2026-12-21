import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH,randomBytes,randomUUID } from 'node:crypto';
import { openDatabase,migrate } from './db.ts';
import { BrowserPush,browserSession } from './browser-push.ts';
import { dispatchNotifications } from '../worker/notifications.ts';

test('active-ride request push is privately queued for subscribed drivers, survives worker handoff and is removed on opt-out',async()=>{
  const db=await openDatabase();
  try{
    await migrate(db);
    const driver=randomUUID(),passenger=randomUUID(),trip=randomUUID();
    for(const id of [driver,passenger]){
      await db.query("INSERT INTO people(id,name,verified) VALUES($1,'Synthetic member',false)",[id]);
      await db.query('INSERT INTO managed_accounts(id) VALUES($1)',[id]);
    }
    await db.query("INSERT INTO web_sessions(id,account_id,tokens,access_expires) VALUES($1,$2,'fixture',clock_timestamp()+interval '1 hour'),($3,$4,'fixture',clock_timestamp()+interval '1 hour')",
      [browserSession('session'),driver,browserSession('passenger-session'),passenger]);
    const deliveries:string[]=[];
    const service=new BrowserPush(db,async(url,options)=>{
      deliveries.push(String(url));
      assert.equal(options?.redirect,'error');
      assert.ok(options?.body instanceof Uint8Array);
      return new Response(null,{status:201});
    });
    await service.initialize();
    const key=service.publicKey().publicKey;
    await service.initialize();
    assert.equal(service.publicKey().publicKey,key);
    const ecdh=createECDH('prime256v1');
    const keys={p256dh:ecdh.generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')};
    const driverEndpoint='https://fcm.googleapis.com/fcm/send/driver-test';
    const passengerEndpoint='https://fcm.googleapis.com/fcm/send/passenger-test';
    await assert.rejects(service.subscribe(driver,'session',{endpoint:'https://127.0.0.1/internal',keys}));
    await service.subscribe(driver,'session',{endpoint:driverEndpoint,keys});
    await service.subscribe(passenger,'passenger-session',{endpoint:passengerEndpoint,keys});
    async function request(){
      await db.query('INSERT INTO outbox(id,type,payload) VALUES($1,$2,$3)',[randomUUID(),'ManagedActiveSeatRequested',JSON.stringify({tripId:trip,recipients:[driver]})]);
      await dispatchNotifications(db);
    }
    await request();
    assert.equal((await db.query('SELECT count(*)::int AS total FROM browser_push_jobs')).rows[0].total,1);
    await service.process();
    await service.process();
    assert.deepEqual(deliveries,[driverEndpoint]);
    await request();
    await service.unsubscribe(driver,{endpoint:driverEndpoint});
    await service.process();
    assert.deepEqual(deliveries,[driverEndpoint]);
    assert.equal((await db.query('SELECT count(*)::int AS total FROM browser_push_subscriptions WHERE session_id=$1',[browserSession('passenger-session')])).rows[0].total,1);
  }finally{await db.close();}
});
