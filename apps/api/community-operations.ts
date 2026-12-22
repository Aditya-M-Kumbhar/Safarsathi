import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database, DatabaseQuery } from './db.ts';
import { DomainError } from './market.ts';

const denied=()=>new DomainError(403,'FORBIDDEN','Community access is required.');
const invalid=(message:string)=>new DomainError(409,'COMMUNITY_CONFLICT',message);
const uuid=z.uuid();
const action=z.discriminatedUnion('action',[
  z.object({action:z.literal('chat'),body:z.string().trim().min(1).max(1000),id:uuid}),
  z.object({action:z.literal('poll'),question:z.string().trim().min(5).max(200),candidates:z.array(uuid).min(2).max(30)}),
  z.object({action:z.literal('vote'),poll:uuid,candidate:uuid}),
  z.object({action:z.literal('close'),poll:uuid}),
  z.object({action:z.literal('transfer'),member:uuid}),
  z.object({action:z.literal('bank'),account:z.string().regex(/^\d{6,20}$/),ifsc:z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/)}),
  z.object({action:z.literal('payout'),beneficiary:uuid,gross:z.number().int().positive().max(1000000000),tax:z.number().int().nonnegative(),reference:z.string().trim().min(3).max(120)})
]);
export class CommunityOperations {
  private readonly encryptionKey:Buffer;
  constructor(private readonly db:Database,key:Buffer|string){this.encryptionKey=createHash('sha256').update(key).update('community-bank-v1').digest();}
  private async role(db:DatabaseQuery,actor:Actor,id:string){
    return (await db.query<{role:string}>("SELECT role FROM memberships WHERE community_id=$1 AND actor_id=$2 AND status='approved'",[id,actor.id])).rows[0]?.role;
  }
  private async earnings(db:DatabaseQuery,id:string){
    return (await db.query<{id:string;name:string;collected:number;earned:number;paid:number;tax:number;last_four:string|null}>(`WITH collections AS (
      SELECT community_admin_id AS beneficiary,amount_minor-refunded_minor AS amount FROM billing_payments WHERE community_id=$1 AND NOT refunded
      UNION ALL SELECT community_admin_id,3000-refunded_minor FROM billing_upi_orders WHERE community_id=$1 AND payment_id IS NOT NULL AND NOT refunded
    ), totals AS (SELECT beneficiary,sum(amount)::bigint AS collected FROM collections WHERE beneficiary IS NOT NULL GROUP BY beneficiary),
    payouts AS (SELECT beneficiary_id,sum(gross_minor)::bigint AS paid,sum(tax_minor)::bigint AS tax FROM community_payout_records WHERE community_id=$1 GROUP BY beneficiary_id)
    SELECT p.id,p.name,coalesce(t.collected,0)::int AS collected,(coalesce(t.collected,0)/10)::int AS earned,
      coalesce(y.paid,0)::int AS paid,coalesce(y.tax,0)::int AS tax,b.last_four
    FROM people p LEFT JOIN totals t ON t.beneficiary=p.id LEFT JOIN payouts y ON y.beneficiary_id=p.id
      LEFT JOIN community_bank_details b ON b.community_id=$1 AND b.beneficiary_id=p.id
    WHERE t.beneficiary IS NOT NULL OR y.beneficiary_id IS NOT NULL OR b.beneficiary_id IS NOT NULL`,[id])).rows;
  }
  private seal(id:string,actor:string,value:object){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.encryptionKey,iv);
    cipher.setAAD(Buffer.from(id+':'+actor));
    return Buffer.concat([iv,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('base64');
  }
  private unseal(id:string,actor:string,sealed:string){
    const data=Buffer.from(sealed,'base64'),decipher=createDecipheriv('aes-256-gcm',this.encryptionKey,data.subarray(0,12));
    decipher.setAAD(Buffer.from(id+':'+actor));decipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString()) as {account:string;ifsc:string};
  }
  async read(actor:Actor,id:string){
    const role=await this.role(this.db,actor,id);
    if(!role&&!actor.owner)throw denied();
    const [chat,polls,earnings,banks]=await Promise.all([
      this.db.query<{id:string;name:string;body:string;created_at:Date}>("SELECT c.id,p.name,c.body,c.created_at FROM community_chat c JOIN people p ON p.id=c.actor_id WHERE c.community_id=$1 AND c.created_at>now()-interval '30 days' ORDER BY c.created_at DESC LIMIT 50",[id]),
      this.db.query<{id:string;question:string;closed_at:Date|null}>("SELECT id,question,closed_at FROM community_polls WHERE community_id=$1 ORDER BY created_at DESC LIMIT 1",[id]),
      actor.owner||role==='owner'?this.earnings(this.db,id):Promise.resolve([]),
      actor.owner?this.db.query<{beneficiary_id:string;sealed:string}>('SELECT beneficiary_id,sealed FROM community_bank_details WHERE community_id=$1',[id]):Promise.resolve({rows:[]})
    ]);
    const poll=polls.rows[0];
    const options=poll?(await this.db.query<{candidate_id:string;name:string;votes:number;selected:boolean}>(`SELECT o.candidate_id,p.name,count(v.voter_id)::int AS votes,coalesce(bool_or(v.voter_id=$2),false) AS selected
      FROM community_poll_options o JOIN people p ON p.id=o.candidate_id LEFT JOIN community_poll_votes v ON v.poll_id=o.poll_id AND v.candidate_id=o.candidate_id
      WHERE o.poll_id=$1 GROUP BY o.candidate_id,p.name ORDER BY p.name`,[poll.id,actor.id])).rows:[];
    return {chat:chat.rows.reverse(),poll:poll?{...poll,options}:null,earnings:actor.owner?earnings:earnings.filter(row=>row.id===actor.id),
      banks:banks.rows.map(row=>({id:row.beneficiary_id,...this.unseal(id,row.beneficiary_id,row.sealed)}))};
  }
  async write(actor:Actor,id:string,input:unknown){
    const value=action.parse(input);
    await this.db.transaction(async tx=>{
      await tx.query('SELECT id FROM market_lock WHERE id=1 FOR UPDATE');
      const group=(await tx.query('SELECT id FROM communities WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!group)throw invalid('Community unavailable.');
      const role=await this.role(tx,actor,id);
      if(!role&&!actor.owner)throw denied();
      if(value.action==='chat'){
        await tx.query('INSERT INTO community_chat(id,community_id,actor_id,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[value.id,id,actor.id,value.body]);

      }else if(value.action==='bank'){
        if(role!=='owner')throw denied();
        await tx.query(`INSERT INTO community_bank_details(community_id,beneficiary_id,sealed,last_four) VALUES($1,$2,$3,$4)
          ON CONFLICT(community_id,beneficiary_id) DO UPDATE SET sealed=excluded.sealed,last_four=excluded.last_four,updated_at=now()`,
          [id,actor.id,this.seal(id,actor.id,{account:value.account,ifsc:value.ifsc}),value.account.slice(-4)]);
      }else if(value.action==='vote'){
        if(!role)throw denied();
        if(!(await tx.query(`SELECT 1 FROM community_polls p JOIN community_poll_options o ON o.poll_id=p.id
          JOIN memberships m ON m.community_id=p.community_id AND m.actor_id=o.candidate_id AND m.status='approved'
          WHERE p.id=$1 AND p.community_id=$2 AND p.closed_at IS NULL AND o.candidate_id=$3`,[value.poll,id,value.candidate])).rows.length)throw invalid('This voting option is unavailable.');
        await tx.query('INSERT INTO community_poll_votes VALUES($1,$2,$3) ON CONFLICT(poll_id,voter_id) DO UPDATE SET candidate_id=excluded.candidate_id',[value.poll,actor.id,value.candidate]);
      }else{
        if(!actor.owner)throw denied();
        if(value.action==='poll'){
          const candidates=[...new Set(value.candidates)];
          if(candidates.length<2|| (await tx.query("SELECT actor_id FROM memberships WHERE community_id=$1 AND status='approved' AND actor_id=ANY($2::uuid[])",[id,candidates])).rows.length!==candidates.length)throw invalid('Select at least two approved members.');
          if((await tx.query('SELECT 1 FROM community_polls WHERE community_id=$1 AND closed_at IS NULL',[id])).rows.length)throw invalid('Close the current poll first.');
          const poll=randomUUID();
          await tx.query('INSERT INTO community_polls(id,community_id,question,created_by) VALUES($1,$2,$3,$4)',[poll,id,value.question,actor.id]);
          for(const candidate of candidates)await tx.query('INSERT INTO community_poll_options VALUES($1,$2)',[poll,candidate]);
        }else if(value.action==='close'){
          await tx.query('UPDATE community_polls SET closed_at=now() WHERE id=$1 AND community_id=$2 AND closed_at IS NULL',[value.poll,id]);
        }else if(value.action==='transfer'){
          if(!(await tx.query("SELECT 1 FROM memberships WHERE community_id=$1 AND actor_id=$2 AND status='approved'",[id,value.member])).rows.length)throw invalid('Choose an approved member.');
          await tx.query("UPDATE memberships SET role='member' WHERE community_id=$1 AND role='owner'",[id]);
          await tx.query("UPDATE memberships SET role='owner' WHERE community_id=$1 AND actor_id=$2",[id,value.member]);
          await tx.query('INSERT INTO operational_audit(id,actor_id,action,reason) VALUES($1,$2,$3,$4)',[randomUUID(),actor.id,'community_owner_transfer',id+':'+value.member]);
        }else if(value.action==='payout'){
          const item=(await this.earnings(tx,id)).find(row=>row.id===value.beneficiary);
          if(!item||value.tax>value.gross||value.gross>Number(item.earned)-Number(item.paid))throw invalid('Payout exceeds the outstanding earnings or tax exceeds the gross amount.');
          await tx.query('INSERT INTO community_payout_records(id,community_id,beneficiary_id,gross_minor,tax_minor,reference,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),id,value.beneficiary,value.gross,value.tax,value.reference,actor.id]);
        }
      }
    });
    return this.read(actor,id);
  }
}
