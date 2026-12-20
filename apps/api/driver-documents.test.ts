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
const reviewer:Actor={id:randomUUID(),name:'Synthetic reviewer',verified:false,assurance:'aal2'};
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
  });
});
after(async()=>db?.close());
test('private upload and explicit review preserve the vehicle revision and reject unrelated access',async()=>{
  const before=await drivers.vehicle(driver.id);
  await assert.rejects(documents.upload(session(driver),'licence','false',pdf),{status:400});
  await assert.rejects(documents.upload(session(driver),'licence','true',Buffer.from('not a file')),{status:400});
  const {id}=await documents.upload(session(driver),'licence','true',pdf);
  const rc=await documents.upload(session(driver),'registration','true',pdf);
  const vehicle=await drivers.vehicle(driver.id);
  assert.equal(vehicle?.state,'pending');assert.equal(vehicle?.revision,before?.revision);assert.equal(vehicle?.documents_version,2);
  assert.notDeepEqual(files.get(driver.id+'/'+id),pdf);
  await assert.rejects(documents.file(session(stranger),id),{status:403});
  await assert.rejects(documents.list(session(stranger),driver.id),{status:403});
  assert.deepEqual((await documents.file(session(reviewer),id)).bytes,pdf);
  const decision={id:driver.id,revision:vehicle!.revision,decision:'approved',evidence:'Synthetic case',licence:'2099-12-31',registration:'2099-12-31',insurance:'2099-12-31'};
  await assert.rejects(db.transaction(tx=>drivers.review(tx,reviewer,decision)),{status:409});
  await db.transaction(tx=>drivers.review(tx,reviewer,{...decision,documentsVersion:2,documentsReviewed:true}));
  assert.equal((await drivers.vehicle(driver.id))?.state,'approved');
  await documents.remove(session(driver),rc.id);assert.equal(files.has(driver.id+'/'+rc.id),false);
  await assert.rejects(documents.file(session(reviewer),rc.id),{status:404});
  const photo=Buffer.from('ffd8ffe000104a4649460001ffd9','hex');
  const uploadedPhoto=await documents.upload(session(driver),'photo','true',photo);
  assert.deepEqual((await documents.profilePhoto(session(driver))).bytes,photo);
  await assert.rejects(documents.file(session(stranger),uploadedPhoto.id),{status:403});
  await assert.rejects(documents.riderPhoto(session(stranger),randomUUID()),{status:404});
});
