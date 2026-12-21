import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, ShieldCheck, Paperclip } from '@phosphor-icons/react';
import { api, uploadSafetyEvidence, type Bootstrap } from './api.ts';
import { Failure, formatDate, PageTitle } from './ui.tsx';
import type { ManagedTrip } from '../../../packages/contracts/managed.ts';

const categories: Record<string, string> = { 'unsafe-driving': 'Unsafe driving', harassment: 'Harassment', 'wrong-vehicle': 'Wrong vehicle', other: 'Something else' };
interface Report { id:string;category:string;created_at:string;closed_at:string|null;pickup?:string;dropoff?:string;evidence_id?:string;evidence_state?:string }
interface QueuedReport extends Report { summary:string;reporter:string;driver_name?:string;driver_id?:string;driver_suspended?:boolean;managed_trip_id?:string }

export function Safety({ data }: { data: Bootstrap }) {
  const [query] = useSearchParams();
  const [selectedRide,setSelectedRide]=useState(query.get('ride')??'');
  const client = useQueryClient();
  const [message,setMessage]=useState(''),[error,setError]=useState(''),[sending,setSending]=useState(false);
  const [saved,setSaved]=useState<string|null>(null),[file,setFile]=useState<File|null>(null);
  const retryKey=useRef({payload:'',key:''});
  const reportForm=useRef<HTMLFormElement>(null);
  const reports=useQuery({queryKey:['safety-reports',data.actor?.id],enabled:!!data.actor,queryFn:()=>api<Report[]>('safety/reports/me')});
  const rides=useQuery({queryKey:['managed-mine',data.actor?.id],enabled:!!data.actor&&!!data.managed,queryFn:()=>api<ManagedTrip[]>('managed/my-trips')});
  async function attach(id:string,proof:File){if(proof.size>5*1024*1024)throw new Error('Choose a file of 5 MB or less.');await uploadSafetyEvidence(id,proof);}
  async function submit(form:HTMLFormElement){
    setSending(true);setMessage('');setError('');
    let reportId=saved;
    try{
      if(!reportId){
        const fields=new FormData(form),ride=fields.get('ride');
        const payload={category:fields.get('category'),summary:fields.get('summary'),...(ride?{managedTripId:ride}:query.get('managedBooking')?{managedBookingId:query.get('managedBooking')}:query.get('booking')?{bookingId:query.get('booking')}:{})};
        const signature=JSON.stringify(payload);
        if(retryKey.current.payload!==signature)retryKey.current={payload:signature,key:crypto.randomUUID()};
        if(file&&file.size>5*1024*1024)throw new Error('Choose a file of 5 MB or less.');
        reportId=(await api<{id:string}>('safety/reports',payload,retryKey.current.key)).id;
        setSaved(reportId);
      }
      if(file)await attach(reportId,file);
      setSaved(null);setFile(null);setSelectedRide(query.get('ride')??'');form.reset();retryKey.current={payload:'',key:''};
      setMessage('Report received. You can check its status below.');
    }catch(failure){setError(reportId?'Your report has been saved. '+(failure as Error).message:(failure as Error).message);}
    finally{setSending(false);await client.invalidateQueries({queryKey:['safety-reports']});}
  }
  return <><PageTitle title="Safety centre" description="Emergency help and ride reporting."/>
    <div className="community-grid">
      <section className="panel"><h2>Emergency assistance</h2><p>For immediate danger or urgent medical help, call the emergency number where you are travelling. In India, call 112.</p><a className="primary" href="tel:112">Call 112</a><p><a className="text-link" href="https://www.mha.gov.in/emergency-response-support-system-erss">Emergency response information</a></p></section>
      <section className="panel"><h2>Check your booking</h2><p>Review pickup details and driver information before your ride.</p><Link className="text-link" to="/my-rides">Open my rides</Link></section>
    </div>
    <section className="panel form-panel section-space concern-form"><h2>Report a concern</h2><p>Share what happened with RideNSync administrators. For urgent help, contact emergency services.</p>
      {!data.support.open?<p>In-app reporting is currently unavailable. <a className="text-link" href="mailto:ridensyncofficial@gmail.com">Contact us</a></p>:
      !data.actor?<Link className="secondary" to={'/auth?next='+encodeURIComponent('/safety'+(query.size?'?'+query.toString():''))}>Sign in to submit a report</Link>:
      <form ref={reportForm} className="form-panel" onSubmit={event=>{event.preventDefault();void submit(event.currentTarget);}}>
        <fieldset disabled={sending||!!saved} className="concern-fields">
          {data.managed&&<label>Related ride<select name="ride" value={selectedRide} onChange={event=>setSelectedRide(event.target.value)}><option value="">General concern</option>{selectedRide&&!rides.data?.some(ride=>ride.id===selectedRide)&&<option value={selectedRide}>Selected ride</option>}{rides.data?.map(ride=><option key={ride.id} value={ride.id}>{ride.pickup} → {ride.dropoff} · {formatDate(ride.departure)}</option>)}</select></label>}
          <Failure value={rides.error?.message}/>
          <label>Type of concern<select name="category">{Object.entries(categories).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
          <label>What happened?<textarea name="summary" minLength={12} maxLength={1000} rows={5} required/></label>
        </fieldset>
        {data.managed&&<label><span><Paperclip size={18} aria-hidden="true"/> Supporting evidence (optional)</span><input type="file" accept="image/jpeg,image/png,application/pdf" disabled={sending} onChange={e=>setFile(e.target.files?.[0]??null)}/><small>One JPG, PNG or PDF, up to 5 MB. Shared privately with authorized reviewers.</small></label>}
        <button className="primary" disabled={sending}>{sending?'Submitting…':saved?'Retry evidence upload':'Send report'}</button>
        {saved&&<button type="button" className="secondary" onClick={()=>{setSaved(null);setFile(null);setSelectedRide(query.get('ride')??'');reportForm.current?.reset();retryKey.current={payload:'',key:''};setError('');setMessage('Report received without evidence.');}}>Finish without evidence</button>}
        {message&&<p role="status">{message}</p>}<Failure value={error}/>
      </form>}
      <Failure value={reports.error?.message}/>
      {!!reports.data?.length&&<div className="list-stack"><h3>Your reports</h3>{reports.data.map(report=><article className="report-history" key={report.id}><strong>{categories[report.category]}</strong><span className="report-state">{report.closed_at?'Reviewed':'Received'}</span>{report.pickup&&<p>{report.pickup} → {report.dropoff}</p>}<small>{formatDate(report.created_at)}</small>{report.evidence_state==='ready'&&<a className="text-link" href={'/api/v1/safety/evidence/'+report.evidence_id+'/file'}>Download evidence</a>}{data.managed&&!report.closed_at&&report.id!==saved&&report.evidence_state!=='ready'&&<form className="form-panel" onSubmit={async event=>{event.preventDefault();const proof=new FormData(event.currentTarget).get('proof');if(!(proof instanceof File)||!proof.size)return;setSending(true);setError('');try{await attach(report.id,proof);await client.invalidateQueries({queryKey:['safety-reports']});}catch(e){setError((e as Error).message);}finally{setSending(false);}}}><label>Add evidence<input name="proof" type="file" accept="image/jpeg,image/png,application/pdf" required/></label><button className="secondary" disabled={sending}>Upload evidence</button></form>}</article>)}</div>}
      {data.support.canReview||data.support.canConfigure?<Link className="text-link" to="/admin/safety">Safety operations</Link>:null}
    </section>
  </>;
}

export function SafetyAdmin({data}:{data:Bootstrap}){
  const client=useQueryClient(),[error,setError]=useState(''),[saving,setSaving]=useState(false);
  const [status,setStatus]=useState('open'),[page,setPage]=useState(0);
  const permitted=data.support.canReview||data.support.canConfigure;
  const queue=useQuery({queryKey:['safety-queue',data.actor?.id,status,page],enabled:data.support.canReview,queryFn:()=>api<QueuedReport[]>('admin/safety/reports?status='+status+'&page='+page)});
  async function update(path:string,body:unknown){setSaving(true);setError('');try{await api(path,body);await client.invalidateQueries();}catch(failure){setError((failure as Error).message);}finally{setSaving(false);}}
  if(!permitted)return <><PageTitle title="Safety operations" description="Access is restricted to authorized staff."/><Link className="secondary" to={data.actor?'/profile':'/auth?next=%2Fadmin%2Fsafety'}>{data.actor?'Go to profile':'Sign in'}</Link></>;
  return <><PageTitle title="Safety operations" description="Review concerns and manage driver access." action={data.actor?.owner&&<Link className="secondary" to="/admin">Administration</Link>}/>
    <Failure value={error||queue.error?.message}/>
    {data.support.canReview&&<section className="list-stack"><div className="admin-queue-toolbar"><h2>Reports</h2><label>Status<select aria-label="Report status" value={status} onChange={event=>{setStatus(event.target.value);setPage(0);}}><option value="open">Awaiting review</option><option value="reviewed">Reviewed</option><option value="all">All reports</option></select></label></div>
      {queue.isFetching&&<p role="status">Loading reports…</p>}
      {queue.data?.length===0&&<div className="panel chat-empty"><ShieldCheck size={32} weight="duotone"/><p>No reports in this view.</p></div>}
      {queue.data?.map(report=><article className="panel admin-report" key={report.id}>
        <div className="report-heading"><h3><Flag size={20} aria-hidden="true"/> {categories[report.category]}</h3><span className="report-state">{report.closed_at?'Reviewed':'Awaiting review'}</span></div>
        <small>{formatDate(report.created_at)} · Reported by {report.reporter}</small>
        {report.pickup&&<div className="report-ride"><strong>{report.pickup} → {report.dropoff}</strong><span>Driver: {report.driver_name} {report.driver_suspended?' · Suspended':''}</span></div>}
        <p className="report-summary">{report.summary}</p>
        {report.evidence_state==='ready'&&<a className="text-link" href={'/api/v1/safety/evidence/'+report.evidence_id+'/file'}><Paperclip size={18}/> Download evidence</a>}
        {report.evidence_state&&report.evidence_state!=='ready'&&<small>Evidence upload pending</small>}
        <div className="admin-report-actions">
          {!report.closed_at&&<form className="form-panel" onSubmit={event=>{event.preventDefault();void update('admin/safety/reports/'+report.id+'/close',{reason:new FormData(event.currentTarget).get('reason')});}}><label>Resolution note<input name="reason" required minLength={8} maxLength={300}/></label><button className="secondary" disabled={saving}>Mark reviewed</button></form>}
          {data.support.canConfigure&&report.driver_id&&<form className="form-panel" onSubmit={event=>{event.preventDefault();const reason=new FormData(event.currentTarget).get('reason');if(window.confirm(report.driver_suspended?'Restore this driver’s access?':'Suspend driving access and cancel scheduled rides? Rides already underway can be completed.'))void update('admin/safety/reports/'+report.id+'/driver-access',{suspended:!report.driver_suspended,reason});}}><label>Reason for driver access change<input name="reason" minLength={8} maxLength={300} required/></label><button className="secondary" disabled={saving}>{report.driver_suspended?'Restore driver access':'Suspend driver access'}</button></form>}
        </div>
      </article>)}
      <div className="row-actions"><button className="secondary" disabled={page===0||queue.isFetching} onClick={()=>setPage(value=>value-1)}>Previous</button><button className="secondary" disabled={queue.data?.length!==50||queue.isFetching} onClick={()=>setPage(value=>value+1)}>Next</button></div>
    </section>}
    {data.support.canConfigure&&<form className="panel form-panel section-space" onSubmit={event=>{event.preventDefault();void update('admin/safety/availability',{open:!data.support.open,reason:new FormData(event.currentTarget).get('reason')});}}><h2>Report intake</h2><p>{data.support.open?'Open':'Closed'}</p><label>Reason for change<input name="reason" required minLength={8} maxLength={300}/></label><button className="secondary" disabled={saving}>{data.support.open?'Close intake':'Open intake'}</button></form>}
  </>;
}
