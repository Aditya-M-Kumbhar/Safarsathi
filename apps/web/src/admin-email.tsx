import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { EnvelopeSimple } from '@phosphor-icons/react';
import { api } from './api.ts';
import { Failure } from './ui.tsx';

type EmailStatus={configured:boolean;limit:number;used:number;remaining:number;today:number;pending:number;awaiting_address:number;accepted:number;uncertain:number;nextAvailableAt?:string|null};
type DriverContact={email:string|null;name:string};
type SendResult={status:'accepted'|'failed'|'uncertain'|'sending'};

export function AdminEmail({actor,driverId}:{actor:string;driverId?:string}) {
  const client=useQueryClient();
  const [open,setOpen]=useState(!driverId);
  const [recipient,setRecipient]=useState(''),[subject,setSubject]=useState(''),[body,setBody]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const request=useRef({signature:'',key:''});
  const status=useQuery({queryKey:['admin-email',actor],queryFn:()=>api<EmailStatus>('admin/email'),enabled:open,refetchInterval:15000});
  const driver=useQuery({queryKey:['admin-email-contact',actor,driverId],queryFn:()=>api<DriverContact>('admin/email/driver/'+driverId),enabled:open&&!!driverId});
  if(!open)return <button className="secondary" type="button" onClick={()=>setOpen(true)}><EnvelopeSimple size={18}/> Email driver</button>;
  const allowance=status.data;
  const target=driverId?driver.data?.email:recipient;
  async function send(){
    const payload=driverId?{subject,body}:{recipient,subject,body};
    const signature=JSON.stringify(payload);
    if(request.current.signature!==signature)request.current={signature,key:crypto.randomUUID()};
    setBusy(true);setError('');setNotice('');
    try{
      const result=await api<SendResult>(driverId?'admin/email/driver/'+driverId:'admin/email',payload,request.current.key);
      if(result.status==='accepted'){
        setNotice('Email accepted by Brevo for delivery.');setSubject('');setBody('');if(!driverId)setRecipient('');
        request.current={signature:'',key:''};
      }else if(result.status==='failed'){
        setError('Brevo rejected this email. Check the recipient and sender configuration before retrying.');
        request.current={signature:'',key:''};
      }else setNotice('Delivery could not be confirmed. Check Brevo’s transactional logs before sending again.');
    }catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);await client.invalidateQueries({queryKey:['admin-email',actor]});}
  }
  return <section className={driverId?'email-driver-compose':'panel section-space admin-email'} aria-label={driverId?'Email driver':'Email centre'}>
    <div className="email-admin-heading"><h2><EnvelopeSimple size={22}/> {driverId?'Email driver':'Email centre'}</h2>
      {driverId&&<button className="text-link" type="button" onClick={()=>setOpen(false)}>Close</button>}
    </div>
    <Failure value={error||status.error?.message||driver.error?.message}/>
    {allowance&&<><div className="email-quota"><div><strong>{allowance.remaining}</strong><span>emails available now</span></div><div><strong>{allowance.today}</strong><span>attempted today (IST)</span></div><div><strong>{allowance.limit}</strong><span>shared 24-hour limit</span></div></div>
      <progress className="email-quota-progress" max={allowance.limit} value={allowance.used} aria-label="Email sending allowance used"/>
      {!driverId&&<p className="email-queue-summary">Welcome emails: {allowance.accepted} accepted · {allowance.pending} queued · {allowance.awaiting_address} awaiting verified address{allowance.uncertain>0?' · '+allowance.uncertain+' need delivery confirmation':''}.</p>}
      {!allowance.configured&&<p className="notice">Brevo is not configured.</p>}
      {allowance.remaining===0&&<p className="notice">The shared allowance is currently exhausted. Queued welcome emails resume automatically{allowance.nextAvailableAt?' from '+new Date(allowance.nextAvailableAt).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):' as capacity becomes available'}.</p>}
    </>}
    <form className="form-panel" onSubmit={event=>{event.preventDefault();void send();}}>
      {driverId?<label>Recipient<input readOnly value={driver.data?.email||''} placeholder={driver.isPending?'Loading verified email…':'No verified email address'}/></label>:
        <label>Recipient email<input type="email" value={recipient} onChange={event=>setRecipient(event.target.value)} required maxLength={254} placeholder="name@example.com"/></label>}
      <label>Subject<input value={subject} onChange={event=>setSubject(event.target.value)} required maxLength={150} placeholder="Your RideNSync update"/></label>
      <label>Message<textarea rows={6} value={body} onChange={event=>setBody(event.target.value)} required maxLength={5000} placeholder="Write your message…"/></label>
      <small>Your message will use the RideNSync branded email layout.</small>
      <button className="primary" type="submit" disabled={busy||!allowance?.configured||!allowance.remaining||!target||!subject.trim()||!body.trim()}>{busy?'Sending…':'Send email'}</button>
      {notice&&<p role="status" className="notice">{notice}</p>}
    </form>
  </section>;
}
