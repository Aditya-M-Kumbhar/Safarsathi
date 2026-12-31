import {registrationCheck} from './screening.ts';
import {dispatchNotifications,notifications} from '../worker/notifications.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase, migrate, type Database } from './db.ts';
import { DriverOperations } from './drivers.ts';
import { DriverDocuments } from './driver-documents.ts';
import type { Actor } from '../../packages/contracts/index.ts';
let db:Database, drivers:DriverOperations, documents:DriverDocuments;
const driver:Actor={id:randomUUID(),name:'Synthetic document owner',verified:false};
const stranger:Actor={id:randomUUID(),name:'Synthetic stranger',verified:false};
const reviewer:Actor={id:randomUUID(),name:'Synthetic reviewer',owner:true,verified:false,assurance:'aal2'};
const session=(account:Actor)=>({account,access:'fixture-access'});
const files=new Map<string,Buffer>();
const pdf=Buffer.from('%PDF-1.4\nSynthetic fixture only\n%%EOF');
before(async()=>{
  db=await openDatabase();await migrate(db);drivers=new DriverOperations(db);
  for(const member of [driver,stranger,reviewer]){
    await db.query('INSERT INTO people(id,name) VALUES ($1,$2)',[member.id,member.name]);
    await db.query('INSERT INTO managed_accounts(id) VALUES ($1)',[member.id]);
  }
  await db.query("INSERT INTO platform_roles(account_id,role) VALUES ($1,'vehicle_reviewer')",[reviewer.id]);
  await db.transaction(tx=>drivers.submit(tx,driver,{vehicle:'Synthetic car',plate:'TEST01',seats:2}));
  documents=new DriverDocuments(db,drivers,{url:'https://storage.example',publishableKey:'fixture-key',encryptionKey:'ab'.repeat(32)},async(input,init)=>{
    const path=String(input).split('/driver-documents/')[1];
    if(init?.method==='POST'){files.set(path,Buffer.from(init.body as Uint8Array));return new Response('{}');}
    if(init?.method==='DELETE'){const {prefixes}=JSON.parse(String(init.body));prefixes.forEach((key:string)=>files.delete(key));return new Response('[]');}
    const file=files.get(path);return file?new Response(new Uint8Array(file)):new Response('',{status:404});
  },async(name)=>({rcResult:'match',passed:name==='Synthetic Licence',detail:name==='Synthetic Licence'?'Checks passed':'Flagged'}));
});
after(async()=>db?.close());
test('private upload and explicit review preserve the vehicle revision and reject unrelated access',async()=>{
  const before=await drivers.vehicle(driver.id);
  await assert.rejects(documents.upload(session(driver),'licence','false',pdf),{status:400});
  await assert.rejects(documents.upload(session(driver),'licence','true',Buffer.from('not a file')),{status:400});
  const {id}=await documents.upload(session(driver),'licence','true',pdf);
  const rc=await documents.upload(session(driver),'registration','true',pdf);
  await assert.rejects(documents.compare(session(driver)),{status:409});
  const portrait=await documents.upload(session(driver),'photo','true',Buffer.from('ffd8ffe000104a4649460001ffd9','hex'));
  assert.deepEqual(await documents.compare(session(driver)),{queued:true});
  for(let i=0;i<50&&String((await drivers.queue(reviewer))[0].screening)==='Checking';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.match(String((await drivers.queue(reviewer))[0].screening),/PDF/);
  await documents.remove(session(driver),portrait.id);
  assert.equal((await drivers.queue(reviewer))[0].screening,null);
  const vehicle=await drivers.vehicle(driver.id);
  assert.equal(vehicle?.state,'pending');assert.equal(vehicle?.revision,before?.revision);assert.equal(vehicle?.documents_version,4);
  assert.notDeepEqual(files.get(driver.id+'/'+id),pdf);
  await assert.rejects(documents.file(session(stranger),id),{status:403});
  await assert.rejects(documents.list(session(stranger),driver.id),{status:403});
  assert.deepEqual((await documents.file(session(reviewer),id)).bytes,pdf);
  const decision={id:driver.id,revision:vehicle!.revision,decision:'approved',evidence:'Synthetic case',licence:'2099-12-31',registration:'2099-12-31',insurance:'2099-12-31'};
  await assert.rejects(db.transaction(tx=>drivers.review(tx,reviewer,decision)),{status:409});
  await assert.rejects(db.transaction(tx=>drivers.review(tx,{...reviewer,owner:false},{...decision,documentsVersion:4,documentsReviewed:true})),{status:403});
  await db.transaction(tx=>drivers.review(tx,reviewer,{...decision,documentsVersion:4,documentsReviewed:true}));
  assert.equal((await drivers.vehicle(driver.id))?.state,'approved');
  await documents.remove(session(driver),rc.id);assert.equal(files.has(driver.id+'/'+rc.id),false);
  await assert.rejects(documents.file(session(reviewer),rc.id),{status:404});
  const photo=Buffer.from('ffd8ffe000104a4649460001ffd9','hex');
  const uploadedPhoto=await documents.upload(session(driver),'photo','true',photo);
  assert.deepEqual((await documents.profilePhoto(session(driver))).bytes,photo);
  await assert.rejects(documents.file(session(stranger),uploadedPhoto.id),{status:403});
  await assert.rejects(documents.riderPhoto(session(stranger),randomUUID()),{status:404});
});

test('only a current Stage 1 pass notifies its driver, with no automatic approval',async()=>{
  const image=Buffer.from('ffd8ffe000104a4649460001ffd9','hex');
  for(const pass of [false,true]){
    const person={id:randomUUID(),name:'Fixture profile',verified:false};
    await db.query('INSERT INTO people(id,name) VALUES($1,$2)',[person.id,person.name]);
    await db.query('INSERT INTO managed_accounts(id) VALUES($1)',[person.id]);
    await db.transaction(tx=>drivers.submit(tx,person,{licenceName:pass?'Synthetic Licence':'Other Name',vehicle:'Test car',plate:pass?'TEST02':'TEST03',seats:2}));
    await documents.upload(session(person),'licence','true',image);
    await documents.upload(session(person),'registration','true',image);
    const photo=await documents.upload(session(person),'photo','true',image);
    await documents.compare(session(person));
    await assert.rejects(documents.compare(session(person)),{status:409});
    for(let i=0;i<100;i++){
      if((await drivers.queue(reviewer)).find(r=>r.actor_id===person.id)?.screening!=='Checking')break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    await dispatchNotifications(db);
    await dispatchNotifications(db);
    const inbox=await notifications(db,person.id);
    assert.deepEqual(inbox.map(row=>row.kind),pass?['ManagedDriverStageOnePassed']:[]);
    assert.equal((await notifications(db,stranger.id)).length,0);
    assert.equal((await drivers.vehicle(person.id))?.state,'pending');
    assert.equal((await drivers.vehicle(person.id))?.stage_one_passed,pass);
    await assert.rejects(drivers.monitoring(person),{status:403});
    if(pass){
      const vehicle=await drivers.vehicle(person.id);
      await db.transaction(tx=>drivers.review(tx,reviewer,{id:person.id,revision:vehicle!.revision,documentsVersion:vehicle!.documents_version,
        decision:'rejected',reason:'Expired document fixture',nameVerified:true,faceVerified:true}));
      await dispatchNotifications(db);
      assert.deepEqual((await notifications(db,person.id)).map(n=>n.kind),['ManagedDriverReapply']);
      assert.equal((await drivers.vehicle(person.id))?.feedback?.[0].comment,'Expired document fixture');
      await db.transaction(tx=>drivers.submit(tx,person,{licenceName:'Synthetic Licence',vehicle:'Test car',plate:'TEST02',seats:2}));
      assert.equal((await drivers.vehicle(person.id))?.feedback?.length,1);
      const stats=await drivers.monitoring(reviewer);
      const rated=stats.filter(r=>r.name_verified!==null);
      assert.equal(rated.length,1);
      assert.equal(rated[0].name_verified,true);
      assert.equal(rated[0].face_verified,true);
      assert.equal(rated[0].name_result,'match');
      assert.equal(rated[0].n,1);
      assert.ok(!JSON.stringify(stats).includes(person.id));
    }
    await documents.remove(session(person),photo.id);
    assert.equal((await notifications(db,person.id)).length,0);
  }
});

test('RC comparison separates mismatches from unreadable documents',()=>{
  const lines=['Regn. No: MH 12 AB 1234','Maker: Tata','Model: Altroz'].map(text=>({text,confidence:95}));
  const trim=['Registration No: MH12AB1234','Maker: Tata Motors Passenger Vehicles Limited','Model: Nexon Pure Plus Petrol CNG'].map(text=>({text,confidence:95}));
  assert.equal(registrationCheck('MH12AB1234','Tata Nexon',trim),'match');
  assert.equal(registrationCheck('MH12AB1234','Tata Nex',trim),'flag');
  assert.equal(registrationCheck('MH12AB1234','Tata',trim),'uncertain');
  assert.equal(registrationCheck('MH12-AB-1234','Tata Altroz white',lines),'match');
  assert.equal(registrationCheck('MH12AB1235','Tata Altroz',lines),'flag');
  assert.equal(registrationCheck('MH12AB1234','Tata Tiago',lines),'flag');
  assert.equal(registrationCheck('MH12AB1234','Tata Altroz',lines.slice(0,2)),'uncertain');
  assert.equal(registrationCheck('MH12AB1234','Tata Altroz',lines.map(l=>({...l,confidence:25}))),'uncertain');
});
