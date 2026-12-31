import {Bank,money as rupees,net} from './operations.tsx';
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api.ts';
import { Failure } from './ui.tsx';

type Member={id:string;name:string;role:string;status:string};
type Workspace={bps:number|null;months:{month:string;revenue:number;personal:number|null}[];chat:{id:string;name:string;body:string;created_at:string}[];poll:{id:string;question:string;closed_at:string|null;options:{candidate_id:string;name:string;votes:number;selected:boolean}[]}|null;earnings:{id:string;name:string;collected:number;earned:number;paid:number;tax:number;last_four:string|null}[]};
export function CommunityRules({admin=false}:{admin?:boolean}){
  return <div className="notice"><strong>{admin?'Community administrator responsibilities':'Community membership'}</strong><p>{admin?'Review membership requests fairly, keep discussions respectful and protect members’ personal information. You may earn 10% of confirmed membership payments attributed to your community, with applicable tax deductions. Submit bank details securely for payout review.':'Respect other members and keep conversations relevant. Membership requests require approval. Your community administrator may earn 10% of membership payments allocated by ride activity, subject to tax.'}</p><p>Approved members can <a className="text-link" href="mailto:ridensyncofficial@gmail.com?subject=Community%20administration">contact RideNSync</a> to request an administrator change. RideNSync may conduct a member poll and appoint the new administrator.</p></div>;
}
export function CommunityWorkspace({section,id,actor,owner,platform,members=[]}:{section:string;id:string;actor:string;owner:boolean;platform:boolean;members?:Member[]}){
  const client=useQueryClient(),key=['community-workspace',actor,id];
  const query=useQuery({queryKey:key,queryFn:({signal})=>api<Workspace>('communities/'+id+'/operations',undefined,undefined,signal),enabled:!['members','invitations'].includes(section),gcTime:0,refetchInterval:section==='conversation'||section==='public'||section==='elections'?15000:false});
  const inFlight=useRef(false);
  const messageAttempt=useRef<{body:string;id:string}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[question,setQuestion]=useState('Who should administer this community?'),[candidates,setCandidates]=useState<string[]>([]),[successor,setSuccessor]=useState(''),[account,setAccount]=useState(''),[ifsc,setIfsc]=useState(''),[beneficiary,setBeneficiary]=useState(''),[gross,setGross]=useState(''),[tax,setTax]=useState('0'),[reference,setReference]=useState('');
  async function send(payload:object){
    if(inFlight.current)return false;
    inFlight.current=true;
    setBusy(true);setError('');
    try{
      const result=await api<Workspace>('communities/'+id+'/operations',payload);
      await client.cancelQueries({queryKey:key,exact:true});
      client.setQueryData(key,result);
      if('action' in payload&&payload.action==='transfer')await Promise.all([
        client.invalidateQueries({queryKey:['members',actor,id]}),client.invalidateQueries({queryKey:['bootstrap']}),client.invalidateQueries({queryKey:['operations-directory']})]);
      return true;
    }
    catch(failure){setError((failure as Error).message);return false;}finally{inFlight.current=false;setBusy(false);}
  }
  async function sendMessage(){
    const body=message.trim();
    if(messageAttempt.current?.body!==body)messageAttempt.current={body,id:crypto.randomUUID()};
    if(await send({action:'chat',...messageAttempt.current})){
      messageAttempt.current=null;
      setMessage(previous=>previous.trim()===body?'':previous);
    }
  }
  const current=query.data,poll=current?.poll,eligible=members.filter(member=>member.status==='approved'),successors=eligible.filter(member=>member.role!=='owner');
  if(['members','invitations'].includes(section))return null;
  if(query.isPending)return <p role="status">Loading community workspace…</p>;
  if(!current)return <div><Failure value={query.error?.message}/><button className="secondary" onClick={()=>void query.refetch()}>Retry workspace</button></div>;
  return <div className="list-stack section-space">{section==='public'&&<CommunityRules admin={owner}/>}<Failure value={error||query.error?.message}/>
    {(section==='public'||section==='conversation')&&<section className="panel form-panel"><h2>Community conversation</h2>
      {!platform&&<button className="secondary" disabled={busy} onClick={()=>{if(window.confirm('Post a public election request in this community?'))void send({action:'election-request',id:crypto.randomUUID()});}}>Request an election</button>}<small>Recent messages · retained for 30 days</small><div style={{maxHeight:320,overflowY:'auto'}}>{current?.chat.map(item=><div className="membership-row" key={item.id}><div><strong>{item.name}</strong><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{item.body}</p></div><small>{new Date(item.created_at).toLocaleDateString()}</small></div>)}{!current?.chat.length&&<p>No messages yet. Say hello!</p>}</div>
      <form className="form-panel" onSubmit={event=>{event.preventDefault();void sendMessage();}}><label>Message<textarea required maxLength={1000} value={message} onChange={event=>setMessage(event.target.value)}/></label><button className="primary" disabled={busy||!message.trim()}>Send message</button></form></section>}
    {(section==='elections'||section==='public')&&(poll||platform)&&<section className="panel form-panel"><h2>Community elections</h2>{poll&&<><strong>{poll.question}</strong><p>{poll.closed_at?'Voting closed':'Voting open'}</p>{poll.options.map(option=><div className="membership-row" key={option.candidate_id}><span>{option.name} · {option.votes} votes{option.selected?' · Your vote':''}</span>{!poll.closed_at&&<button className="secondary" disabled={busy||option.selected} onClick={()=>void send({action:'vote',poll:poll.id,candidate:option.candidate_id})}>Vote</button>}</div>)}{platform&&!poll.closed_at&&<button className="secondary" disabled={busy} onClick={()=>void send({action:'close',poll:poll.id})}>Close voting</button>}</>}
    {platform&&(!poll||poll.closed_at)&&<form className="form-panel" onSubmit={async event=>{event.preventDefault();if(await send({action:'poll',question,candidates}))setCandidates([]);}}>{eligible.length<2&&<p className="notice">Approve at least two community members before opening an election.</p>}<label>Poll question<input required value={question} maxLength={200} onChange={event=>setQuestion(event.target.value)}/></label>{eligible.map(member=><label key={member.id} className="membership-consent"><input type="checkbox" checked={candidates.includes(member.id)} onChange={event=>setCandidates(old=>event.target.checked?[...old,member.id]:old.filter(id=>id!==member.id))}/>{member.name}</label>)}<button className="primary" disabled={busy||candidates.length<2}>Open election</button></form>}
    {platform&&<form className="form-panel" onSubmit={async event=>{event.preventDefault();if(window.confirm('Appoint this member as community administrator?')&&await send({action:'transfer',member:successor}))setSuccessor('');}}>{!successors.length&&<p className="notice">No other approved member is available to appoint. Approve another member first.</p>}<label>Appoint administrator<select disabled={!successors.length} required value={successor} onChange={event=>setSuccessor(event.target.value)}><option value="">Choose approved member</option>{successors.map(member=><option value={member.id} key={member.id}>{member.name}</option>)}</select></label><button className="primary" disabled={busy||!successor}>Appoint administrator</button></form>}</section>}
    {section==='elections'&&!poll&&!platform&&<p>No election is open. Request one in Conversation.</p>}
    {section==='earnings'&&(owner||platform)&&<section className="panel form-panel"><h2>Community earnings</h2><p>Each payment uses completed driver and passenger trips from the preceding 30 days. Community rides count directly. General rides and rides outside current memberships split equally across approved groups. With no rides, the whole fee splits equally.</p>
      <p>For 20 community and 40 General rides, ₹10 goes directly to the community and ₹20 is shared. The administrator at payment verification earns 10% of attributed receipts after refunds. Fractions of a paise carry across months.</p>
      <h3>Monthly receipts · India time</h3>
      {current?.months.map(m=>{const gross=Math.floor((platform?m.revenue:m.personal??0)/10);return <div key={m.month} className="ops-line"><strong>{m.month}</strong><span><small>Community revenue</small>{rupees(m.revenue)}</span><span><small>{platform?'All admins':'Your share'} · est.</small>{rupees(gross)}</span><span><small>Estimated net</small>{net(gross,current.bps)}</span></div>;})}
      <p>{current?.bps==null?'Awaiting withholding rate':'Current estimate uses '+current.bps/100+'% withholding. Actual amounts are recorded at payment.'}</p>
      {platform&&<form className="form-panel" onSubmit={e=>{e.preventDefault();void send({action:'deduction',bps:Math.round(Number(new FormData(e.currentTarget).get('rate'))*100)});}}><label>Estimated withholding (%)<input required type="number" name="rate" step="0.01" min="0" max="100"/></label><button className="secondary" disabled={busy}>Save rate</button></form>}
      <h3>All-time settlement</h3>{!current.earnings.length&&<p>No attributed payments yet.</p>}{current.earnings.map(row=><div className="membership-row" key={row.id}><div><strong>{row.name}</strong><p>Collected {rupees(row.collected)} · Earned {rupees(row.earned)} · Paid {rupees(row.paid)} · Tax {rupees(row.tax)}</p><p>Net paid {rupees(row.paid-row.tax)} · Estimated net due {row.earned>=row.paid?net(row.earned-row.paid,current.bps):'Refund adjustment required'}</p><p>Outstanding {rupees(row.earned-row.paid)}{row.last_four?' · Bank ending '+row.last_four:''}</p>{platform&&row.last_four&&<Bank group={id} member={row.id} viewer={actor}/>}</div></div>)}
    {owner&&<form className="form-panel" onSubmit={async event=>{event.preventDefault();if(await send({action:'bank',account,ifsc})){setAccount('');setIfsc('');}}}><h3>Payout bank details</h3><p>Encrypted and visible to RideNSync administration for payout processing.</p><label>Bank account number<input required inputMode="numeric" pattern="[0-9]{6,20}" value={account} onChange={event=>setAccount(event.target.value)}/></label><label>IFSC code<input required pattern="[A-Z]{4}0[A-Z0-9]{6}" value={ifsc} onChange={event=>setIfsc(event.target.value.toUpperCase())}/></label><button className="primary" disabled={busy}>Save bank details</button></form>}
    {platform&&!!current?.earnings.length&&<form className="form-panel" onSubmit={async event=>{event.preventDefault();if(await send({action:'payout',beneficiary,gross:Math.round(Number(gross)*100),tax:Math.round(Number(tax)*100),reference})){setGross('');setReference('');}}}><h3>Record completed payout</h3><label>Beneficiary<select required value={beneficiary} onChange={event=>setBeneficiary(event.target.value)}><option value="">Choose administrator</option>{current.earnings.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label>Gross amount ₹<input type="number" required min="0.01" step="0.01" value={gross} onChange={event=>setGross(event.target.value)}/></label><label>Tax withheld ₹<input type="number" required min="0" step="0.01" value={tax} onChange={event=>setTax(event.target.value)}/></label><label>Transfer reference<input required value={reference} onChange={event=>setReference(event.target.value)}/></label><button className="primary" disabled={busy}>Record payout</button></form>}</section>}
  </div>;
}
