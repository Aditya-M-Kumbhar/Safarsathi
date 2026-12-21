import { createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID } from 'node:crypto';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database } from './db.ts';
import { blocked,missing } from './drivers.ts';
import { DomainError } from './market.ts';
import { documentType } from './driver-documents.ts';
import type { SafetyOperations } from './safety.ts';
type Evidence=Record<string,unknown>&{id:string;actor_id:string;report_id:string;content_type:string;byte_size:number;state:string;created_at:Date};
type Session={account:Actor;access:string};
const storageError=()=>new DomainError(503,'STORAGE_UNAVAILABLE','Evidence storage is temporarily unavailable. Your report remains saved.');
export class SafetyEvidence {
  private readonly key:Buffer;
  constructor(private readonly db:Database,private readonly safety:SafetyOperations,private readonly settings:{url:string;publishableKey:string;encryptionKey:string},private readonly request=fetch){
    this.key=createHmac('sha256',Buffer.from(settings.encryptionKey,'hex')).update('ridensync-safety-evidence-v1').digest();
  }
  private path(row:Evidence){return `${row.actor_id}/${row.id}`;}
  private async object(session:Session,row:Evidence,method:'POST'|'GET'|'DELETE',body?:Buffer){
    const base=this.settings.url+'/storage/v1/object/';
    const url=method==='GET'?base+'authenticated/safety-evidence/'+this.path(row):base+'safety-evidence'+(method==='POST'?'/'+this.path(row):'');
    const response=await this.request(url,{method,headers:{apikey:this.settings.publishableKey,Authorization:'Bearer '+session.access,
      ...(method==='POST'?{'Content-Type':'application/octet-stream','x-upsert':'false'}:method==='DELETE'?{'Content-Type':'application/json'}:{})},
      body:method==='DELETE'?JSON.stringify({prefixes:[this.path(row)]}):body?new Uint8Array(body):undefined,signal:AbortSignal.timeout(20000)}).catch(()=>{throw storageError();});
    if(!response.ok)throw storageError();return response;
  }
  private encrypt(row:Evidence,bytes:Buffer){const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,nonce);cipher.setAAD(Buffer.from(this.path(row)));const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);return Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]);}
  private decrypt(row:Evidence,bytes:Buffer){const decipher=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));decipher.setAAD(Buffer.from(this.path(row)));decipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]);}
  async upload(session:Session,reportId:string,bytes:Buffer):Promise<{id:string}>{
    const type=documentType(bytes);
    const row=await this.db.transaction(async tx=>{
      const report=(await tx.query('SELECT id FROM safety_reports WHERE id=$1 AND reporter_id=$2 AND closed_at IS NULL FOR UPDATE',[reportId,session.account.id])).rows[0];if(!report)throw missing();
      const old=(await tx.query<Evidence>('SELECT * FROM safety_report_evidence WHERE report_id=$1',[reportId])).rows[0];
      if(old?.state==='ready')return old;
      if(old?.state==='uploading'&&Date.now()-old.created_at.getTime()<120000)throw blocked('Evidence upload is already running. Try again shortly.');
      if(old){await tx.query("UPDATE safety_report_evidence SET state='removing' WHERE id=$1",[old.id]);return {...old,state:'removing'};}
      return (await tx.query<Evidence>(`INSERT INTO safety_report_evidence(id,report_id,actor_id,content_type,byte_size,state) VALUES ($1,$2,$3,$4,$5,'uploading') RETURNING *`,[randomUUID(),reportId,session.account.id,type,bytes.length])).rows[0];
    });
    if(row.state==='ready')return {id:row.id};
    if(row.state==='removing'){await this.object(session,row,'DELETE');await this.db.query("DELETE FROM safety_report_evidence WHERE id=$1 AND state='removing'",[row.id]);return this.upload(session,reportId,bytes);}
    try{await this.object(session,row,'POST',this.encrypt(row,bytes));await this.db.query("UPDATE safety_report_evidence SET state='ready' WHERE id=$1 AND state='uploading'",[row.id]);return {id:row.id};}
    catch(error){await this.db.query("UPDATE safety_report_evidence SET state='removing' WHERE id=$1 AND state='uploading'",[row.id]);try{await this.object(session,row,'DELETE');await this.db.query("DELETE FROM safety_report_evidence WHERE id=$1 AND state='removing'",[row.id]);}catch{/* Retry from the saved report. */}throw error;}
  }
  async file(session:Session,id:string){
    const row=(await this.db.query<Evidence>("SELECT * FROM safety_report_evidence WHERE id=$1 AND state='ready'",[id])).rows[0];
    if(!row||(row.actor_id!==session.account.id&&!await this.safety.allowed(session.account,'safety_reviewer')))throw missing();
    const response=await this.object(session,row,'GET');const encrypted=Buffer.from(await response.arrayBuffer());if(encrypted.length!==row.byte_size+28)throw storageError();
    const bytes=this.decrypt(row,encrypted);if(documentType(bytes)!==row.content_type)throw storageError();
    await this.db.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES ($1,$2,$3,$4,$5)',[randomUUID(),session.account.id,'safety_evidence_read',row.report_id,'private evidence']);
    return {bytes,type:row.content_type,kind:'concern-evidence'};
  }
}
