import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { migrate,openDatabase } from './db.ts';
import { EmailDelivery } from './email.ts';
import { confirmedEmail,recordEmailContact } from './email-contacts.ts';
import { welcomeEmail,manualEmail } from './email-templates.ts';

test('welcome delivery is once per verified account, including older accounts; admins share the 299-send allowance',async()=>{
  const db=await openDatabase();
  try {
    await migrate(db);
    const owner={id:randomUUID(),name:'Synthetic Admin',verified:false,owner:true};
    const member={id:randomUUID(),name:'Synthetic Member',verified:false};
    const legacy=randomUUID();
    for(const person of [owner,member,{id:legacy,name:'Existing Member'}]){
      await db.query('INSERT INTO people(id,name,verified) VALUES($1,$2,false)',[person.id,person.name]);
      await db.query('INSERT INTO managed_accounts(id) VALUES($1)',[person.id]);
    }
    assert.equal(confirmedEmail({email:'test@example.com'}),undefined);
    assert.equal(confirmedEmail({email:'test@example.com',email_confirmed_at:'2026-01-01'},'wrong@example.com'),undefined);
    const email=confirmedEmail({email:'Member@Example.com',email_confirmed_at:'2026-01-01'},'member@example.com')!;
    await recordEmailContact(db,member.id,email);
    await db.query('INSERT INTO email_contacts(account_id) VALUES($1)',[legacy]);
    const targets:string[]=[];
    const provider:typeof fetch=async(url,options)=>{
      if(String(url).includes('/auth/v1/admin/users/'))return Response.json({id:legacy,email:'legacy@example.com',email_confirmed_at:'2026-01-01',last_sign_in_at:'2026-01-01'});
      assert.equal(String(url),'https://api.brevo.com/v3/smtp/email');
      const payload=JSON.parse(String(options?.body));
      assert.equal(payload.to.length,1);
      targets.push(payload.to[0].email);
      assert.ok(payload.htmlContent.includes('RideNSync'));
      return Response.json({messageId:'mock-'+targets.length},{status:201});
    };
    const service=new EmailDelivery(db,{apiKey:'fixture-key',from:'admin@example.com',name:'RideNSync'},'https://example.com',
      {url:'https://identity.example.com',secret:'fixture-secret'},provider);
    await service.recoverExistingAddress();
    await Promise.all([service.processWelcome(),service.processWelcome(),service.processWelcome()]);
    await recordEmailContact(db,member.id,email);
    assert.equal(await service.processWelcome(),false);
    assert.deepEqual(targets.sort(),['legacy@example.com','member@example.com']);
    const message={recipient:'tester@example.com',subject:'Test',body:'<script>plain text</script>'};
    assert.ok(manualEmail('https://example.com',message.subject,message.body).html.includes('&lt;script&gt;'));
    assert.ok(welcomeEmail('https://example.com','<Test>').html.includes('&lt;Test&gt;'));
    await assert.rejects(service.send(member,randomUUID(),message),{status:403});
    const id=randomUUID();
    assert.equal((await service.send(owner,id,message)).status,'accepted');
    assert.equal((await service.send(owner,id,message)).status,'accepted');
    assert.equal(targets.length,3);
    await db.query(`INSERT INTO email_attempts(id,kind,administrator_id,request_hash,status)
      SELECT gen_random_uuid(),'manual',$1,'fixture','accepted' FROM generate_series(1,295)`,[owner.id]);
    const last=await Promise.allSettled([service.send(owner,randomUUID(),message),service.send(owner,randomUUID(),message)]);
    assert.equal(last.filter(result=>result.status==='fulfilled').length,1);
    assert.equal((await service.status(owner)).remaining,0);
    assert.equal((await service.status(owner)).used,299);
    assert.equal(targets.length,4);
    await db.exec("UPDATE email_attempts SET attempted_at=clock_timestamp()-interval '25 hours'");
    assert.equal((await service.status(owner)).remaining,299);
  }finally{await db.close();}
});

test('an ambiguous provider response is never retried as a second automatic welcome',async()=>{
  const db=await openDatabase();
  try{
    await migrate(db);
    const id=randomUUID();
    await db.query("INSERT INTO people(id,name,verified) VALUES($1,'Synthetic member',false)",[id]);
    await db.query('INSERT INTO managed_accounts(id) VALUES($1)',[id]);
    await recordEmailContact(db,id,'member@example.com');
    let calls=0;
    const service=new EmailDelivery(db,{apiKey:'fixture',from:'admin@example.com',name:'RideNSync'},'https://example.com',undefined,async()=>{
      calls++;throw new Error('network timeout');
    });
    await service.processWelcome();
    await recordEmailContact(db,id,'member@example.com');
    await service.processWelcome();
    assert.equal(calls,1);
    assert.equal((await db.query('SELECT welcome_state FROM email_contacts')).rows[0].welcome_state,'uncertain');
  }finally{await db.close();}
});
