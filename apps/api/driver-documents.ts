import {screen,type Result} from './screening.ts';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database } from './db.ts';
import { blocked, forbidden, missing, type DriverOperations } from './drivers.ts';
import { DomainError } from './market.ts';

const maxBytes = 5 * 1024 * 1024;
const kindSchema = z.enum(['licence','registration','aadhaar','photo']);
type Kind = z.infer<typeof kindSchema>;
type DocumentRow = Record<string,unknown> & { id:string; actor_id:string; kind:Kind; content_type:string; byte_size:number; state:string };
type Session = { account:Actor; access:string };
const providerError = () => new DomainError(503,'STORAGE_UNAVAILABLE','Document storage is temporarily unavailable. Please try again.');

export function documentType(bytes: Buffer, kind?: Kind) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>maxBytes) throw new DomainError(400,'INVALID_INPUT','Choose a file up to 5 MB.');
  const type = bytes.subarray(0,5).toString()==='%PDF-' ? 'application/pdf' :
    bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'image/png' :
    bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')) ? 'image/jpeg' : null;
  if (!type || (kind==='photo' && type==='application/pdf')) throw new DomainError(400,'INVALID_INPUT','Choose a supported PDF, JPEG or PNG file. Photos must be JPEG or PNG.');
  return type;
}
export class DriverDocuments {
  private readonly key:Buffer;
  constructor(private readonly db:Database, private readonly drivers:DriverOperations,
    private readonly settings:{url:string;publishableKey:string;encryptionKey:string},private readonly request=fetch,private readonly compareImages=screen) {
    this.key=createHmac('sha256',Buffer.from(settings.encryptionKey,'hex')).update('ridensync-driver-documents-v1').digest();
  }
  private path(row:DocumentRow) { return `${row.actor_id}/${row.id}`; }
  private async storage(session:Session,row:DocumentRow,method:string,body?:Buffer) {
    const base=this.settings.url+'/storage/v1/object/driver-documents';
    const endpoint=method==='GET'?this.settings.url+'/storage/v1/object/authenticated/driver-documents/'+this.path(row):method==='DELETE'?base:base+'/'+this.path(row);
    const response=await this.request(endpoint,{
      method,headers:{apikey:this.settings.publishableKey,Authorization:'Bearer '+session.access,
        ...(method==='POST'?{'Content-Type':'application/octet-stream','x-upsert':'false'}:method==='DELETE'?{'Content-Type':'application/json'}:{})},
      body:method==='DELETE'?JSON.stringify({prefixes:[this.path(row)]}):body?new Uint8Array(body):undefined,
      signal:AbortSignal.timeout(20000),
    }).catch(()=>{throw providerError();});
    if(!response.ok) throw providerError();
    return response;
  }
  private seal(row:DocumentRow,bytes:Buffer) {
    const nonce=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',this.key,nonce);
    cipher.setAAD(Buffer.from(this.path(row)));
    const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
    return Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]);
  }
  private open(row:DocumentRow,encrypted:Buffer) {
    const decipher=createDecipheriv('aes-256-gcm',this.key,encrypted.subarray(0,12));
    decipher.setAAD(Buffer.from(this.path(row)));decipher.setAuthTag(encrypted.subarray(12,28));
    return Buffer.concat([decipher.update(encrypted.subarray(28)),decipher.final()]);
  }
  private async authorize(session:Session,target:string) {
    if(session.account.id!==target && !await this.drivers.authorized(session.account,'vehicle_reviewer')) throw forbidden();
  }
  async list(session:Session,target:string) {
    await this.authorize(session,target);
    return (await this.db.query('SELECT id,kind,content_type,byte_size,state,created_at FROM driver_documents WHERE actor_id=$1 AND state IN (\'ready\',\'removing\',\'uploading\') ORDER BY created_at DESC',[target])).rows;
  }
  private running=0;
  async compare(session:Session){
    const actor=session.account.id;
    const attempt=randomUUID();
    if(this.running>=1)throw blocked('Comparison busy. Try again shortly.');
    this.running++;
    try{
    const row=(await this.db.query<{revision:number;documents_version:number;plate:string;vehicle:string;rc:string|null;licence_name:string|null;licence:string;photo:string}>(`UPDATE managed_driver_vehicles v SET screening_id=$2,stage_one_passed=false,screening='Checking',screening_started=clock_timestamp()
      FROM driver_documents l,driver_documents p
      WHERE v.actor_id=$1 AND v.state='pending' AND (v.screening IS NULL OR (v.screening='Checking' AND v.screening_started<now()-interval '3 minutes'))
      AND l.actor_id=v.actor_id AND l.kind='licence' AND l.state='ready'
      AND p.actor_id=v.actor_id AND p.kind='photo' AND p.state='ready'
      RETURNING v.revision,v.documents_version,v.licence_name,v.plate,v.vehicle,(SELECT id FROM driver_documents WHERE actor_id=v.actor_id AND kind='registration' AND state='ready') AS rc,l.id AS licence,p.id AS photo`,[actor,attempt])).rows[0];
    if(!row)throw blocked('Upload a licence and photo for a pending application. Each version can be checked once.');
    void (async()=>{
      let passed=false;
      let rcResult:Result='unavailable',nameResult:Result='unavailable',faceResult:Result='unavailable';
      let result='Manual review · Comparison unavailable. Inspect licence and photo.';
      try{
        const licence=await this.file(session,row.licence);
        if(licence.type==='application/pdf')result='Manual review · Open the PDF and compare name and portrait.';
        else if(!row.licence_name)result='Manual review · No licence name entered.';
        else {
          const doc=row.rc?await this.file(session,row.rc):null;
          const rc=doc&&doc.type!=='application/pdf'?{bytes:doc.bytes,plate:row.plate,vehicle:row.vehicle}:undefined;
          const outcome=await this.compareImages(row.licence_name,licence.bytes,(await this.file(session,row.photo)).bytes,rc);
          rcResult=rc?outcome.rcResult??'unavailable':'unavailable';
          result=outcome.detail;
          passed=outcome.passed;
          nameResult=outcome.nameResult??(passed?'match':'unavailable');
          faceResult=outcome.faceResult??(passed?'match':'unavailable');
        }
      }catch{
        result='Manual review · Comparison failed. Inspect licence and photo.';
      }
      if(rcResult!=='match'){
        const prefix=rcResult==='flag'||result.startsWith('Flagged')?'Flagged':'Manual review';
        result=prefix+' · '+(passed?'Licence name and portrait matched.':result.replace(/^(Flagged|Manual review) · /,''))+
          (rcResult==='flag'?' RC discrepancy. Compare registration number, make and model.':' RC inconclusive or unavailable. Check registration number, make and model manually.');
        passed=false;
      }else result+=' RC number and vehicle matched.';
      await this.db.transaction(async tx=>{
        const saved=await tx.query(`UPDATE managed_driver_vehicles SET screening=$4,stage_one_passed=$5
          WHERE actor_id=$1 AND revision=$2 AND documents_version=$3 AND state='pending'
          AND screening_id=$6 AND screening='Checking' RETURNING actor_id`,[actor,row.revision,row.documents_version,result,passed,attempt]);
        if(saved.rows.length)await tx.query(`INSERT INTO screening_metrics(attempt,elapsed_ms,name_result,face_result,rc_result)
          SELECT screening_id,greatest(0,extract(epoch from clock_timestamp()-screening_started)*1000)::int,$2,$3,$4
          FROM managed_driver_vehicles WHERE screening_id=$1`,[attempt,nameResult,faceResult,rcResult]);
        if(passed&&saved.rows.length)await tx.query("INSERT INTO outbox(id,type,payload) VALUES($1,'ManagedDriverStageOnePassed',$2)",
          [attempt,JSON.stringify({attempt,actorId:actor})]);
      });
    })().catch(()=>console.warn('Screening result could not be saved')).finally(()=>{this.running--;});
    return {queued:true};
    }catch(error){this.running--;throw error;}
  }
  async upload(session:Session,rawKind:unknown,consent:unknown,bytes:Buffer) {
    const kind=kindSchema.parse(rawKind), actor=session.account.id;
    if(consent!=='true') throw new DomainError(400,'INVALID_INPUT','Confirm permission to use this file for verification.');
    const type=documentType(bytes,kind);
    const row=await this.db.transaction(async tx=>{
      const vehicle=(await tx.query('SELECT state FROM managed_driver_vehicles WHERE actor_id=$1 FOR UPDATE',[actor])).rows[0];
      if (!vehicle || !['pending','approved','rejected'].includes(String(vehicle.state))) throw blocked('Save your vehicle details before uploading documents.');
      const previous=await tx.query("SELECT id FROM driver_documents WHERE actor_id=$1 AND kind=$2 AND state<>'removed'",[actor,kind]);
      if(previous.rows.length) throw blocked('Remove the previous file before uploading a replacement.');
      const count=await tx.query("SELECT count(*)::int AS total FROM driver_documents WHERE actor_id=$1 AND created_at>clock_timestamp()-interval '1 hour'",[actor]);
      if(Number(count.rows[0].total)>=12) throw new DomainError(429,'RATE_LIMITED','Please wait before uploading more documents.');
      return (await tx.query<DocumentRow>(`INSERT INTO driver_documents(id,actor_id,kind,content_type,byte_size,state) VALUES ($1,$2,$3,$4,$5,'uploading') RETURNING *`,[randomUUID(),actor,kind,type,bytes.length])).rows[0];
    });
    try {
      await this.storage(session,row,'POST',this.seal(row,bytes));
      await this.db.transaction(async tx=>{
        await tx.query('SELECT actor_id FROM managed_driver_vehicles WHERE actor_id=$1 FOR UPDATE',[actor]);
        const ready=await tx.query("UPDATE driver_documents SET state='ready' WHERE id=$1 AND state='uploading' RETURNING id",[row.id]);
        if(!ready.rows.length) throw blocked('The upload was withdrawn.');
        await tx.query('UPDATE managed_driver_vehicles SET screening=NULL,documents_version=documents_version+1 WHERE actor_id=$1',[actor]);
      });
    } catch(error) {
      await this.db.query("UPDATE driver_documents SET state='removing' WHERE id=$1 AND state='uploading'",[row.id]);
      await this.remove(session,row.id).catch(()=>{});
      throw error;
    }
    return {id:row.id};
  }
  async remove(session:Session,id:string) {
    const row=(await this.db.query<DocumentRow>('SELECT * FROM driver_documents WHERE id=$1',[id])).rows[0];
    if(!row) throw missing();
    await this.authorize(session,row.actor_id);
    if(row.state==='removed') return {removed:true};
    if(row.state==='uploading' && new Date(String(row.created_at)).getTime()>Date.now()-120000)
      throw blocked('The upload is in progress. Try again in two minutes.');
    await this.db.transaction(async tx=>{
      await tx.query('SELECT actor_id FROM managed_driver_vehicles WHERE actor_id=$1 FOR UPDATE',[row.actor_id]);
      const changed=await tx.query("UPDATE driver_documents SET state='removing' WHERE id=$1 AND state IN ('ready','uploading') RETURNING id",[id]);
      if(changed.rows.length) await tx.query('UPDATE managed_driver_vehicles SET screening=NULL,documents_version=documents_version+1 WHERE actor_id=$1',[row.actor_id]);
    });
    await this.storage(session,row,'DELETE');
    await this.db.query("UPDATE driver_documents SET state='removed' WHERE id=$1 AND state='removing'",[id]);
    return {removed:true};
  }
  async file(session:Session,id:string,tripId?:string) {
    const row=(await this.db.query<DocumentRow>("SELECT * FROM driver_documents WHERE id=$1 AND state='ready'",[id])).rows[0];
    if(!row) throw missing();
    if(tripId && row.kind==='photo') {
      const allowed=await this.db.query(`SELECT 1 FROM managed_trips t JOIN managed_trip_bookings b ON b.trip_id=t.id
        WHERE t.id=$1 AND t.driver_id=$2 AND b.passenger_id=$3 AND b.state='confirmed' AND t.state IN ('published','active') AND t.arrival>clock_timestamp()-interval '4 hours'`,[tripId,row.actor_id,session.account.id]);
      if(!allowed.rows.length) throw missing();
    } else await this.authorize(session,row.actor_id);
    const response=await this.storage(session,row,'GET');
    const encrypted=Buffer.from(await response.arrayBuffer());
    if(encrypted.length!==row.byte_size+28) throw providerError();
    const bytes=this.open(row,encrypted);
    if(documentType(bytes,row.kind)!==row.content_type) throw providerError();
    await this.db.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES ($1,$2,$3,$4,$5)',[randomUUID(),session.account.id,'driver_document_read',row.actor_id,row.kind]);
    return {bytes,type:row.content_type,kind:row.kind};
  }
  async riderPhoto(session:Session,tripId:string) {
    const row=(await this.db.query<{id:string}>(`SELECT d.id FROM driver_documents d JOIN managed_trips t ON t.driver_id=d.actor_id JOIN managed_trip_bookings b ON b.trip_id=t.id
      WHERE t.id=$1 AND b.passenger_id=$2 AND b.state='confirmed' AND t.state IN ('published','active') AND t.arrival>clock_timestamp()-interval '4 hours' AND d.kind='photo' AND d.state='ready'`,[tripId,session.account.id])).rows[0];
    if(!row) throw missing();
    return this.file(session,row.id,tripId);
  }
  async profilePhoto(session:Session) {
    const row=(await this.db.query<{id:string}>("SELECT id FROM driver_documents WHERE actor_id=$1 AND kind='photo' AND state='ready'",[session.account.id])).rows[0];
    if(!row) throw missing();
    return this.file(session,row.id);
  }
}
