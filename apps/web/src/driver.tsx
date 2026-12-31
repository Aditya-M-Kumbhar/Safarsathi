import {Monitoring,Findings,findings} from './monitoring.tsx';
import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ManagedVehicle, MeetingPlace } from '../../../packages/contracts/managed.ts';
import { api, type Bootstrap } from './api.ts';
import { Failure, formatDate, PageTitle, useCommand } from './ui.tsx';
import { DriverDocumentPanel, ReviewerDocuments } from './driver-documents.tsx';
import { AdminEmail } from './admin-email.tsx';
import { AdminList } from './operations.tsx';

export function DriverVerification({ data }: { data: Bootstrap }) {
  const command = useCommand();
  const [notice,setNotice]=useState('');
  const vehicle = useQuery({ queryKey: ['managed-vehicle',data.actor?.id], enabled: !!data.actor,
    refetchInterval:15000,queryFn: () => api<ManagedVehicle | null>('managed/vehicle') });
  if (!data.actor) return <Navigate to="/auth?next=%2Fdriver" replace/>;
  return <div className="driver-verification-page"><PageTitle title="Driver and vehicle details" description="Manage your vehicle and documents for review."/>
    <section className="panel form-panel vehicle-summary">
      <h2>Vehicle details</h2>
      {!!vehicle.data?.feedback?.length&&<section className="notice"><h3>Administrator comments</h3>
        {vehicle.data.feedback.map(item=><div key={item.revision}><small>Application {item.revision} · {new Date(item.sent_at).toLocaleDateString()}</small><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{item.comment}</p></div>)}
        {vehicle.data.state==='rejected'&&<strong>Replace outdated documents below, correct the form and reapply.</strong>}</section>}
      {vehicle.isPending && <p role="status">Loading verification…</p>}
      {vehicle.data && <div className="vehicle-summary-info"><div><h3>{vehicle.data.vehicle}</h3><p>{vehicle.data.plate} {vehicle.data.registration_region}
        {vehicle.data.valid_until && ' · Valid through ' + formatDate(vehicle.data.valid_until)}</p></div><span className={'vehicle-review-status '+(vehicle.data.state==='approved'?'document-status-ready':'')}>{vehicle.data.state==='pending'?'Review pending':vehicle.data.state}</span></div>}
      <Failure value={vehicle.error?.message || command.failure}/>
      {vehicle.data?.driver_suspended ? <p className="notice">Driving access is suspended. <Link className="text-link" to="/contact-us">Contact support</Link> for assistance.</p> : vehicle.data?.state === 'pending' ? <p>Your vehicle details are saved. You can offer rides while your review is pending.</p> :
        !vehicle.isPending && !vehicle.error && <form className="form-panel vehicle-details-form" onSubmit={async event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          await command.run('managed/submit-vehicle',{ licenceName:fields.get('licenceName'),vehicle:fields.get('vehicle'),registrationRegion:fields.get('region'),vehicleType:fields.get('vehicleType'),
            plate:String(fields.get('plate')).trim().replace(/\s+/g,' ').toUpperCase(),seats:Number(fields.get('seats')) });
        }}>
          <label>Full name as printed on driving licence<input name="licenceName" required minLength={2} maxLength={120} defaultValue={vehicle.data?.licence_name??data.actor.name}/></label>
          <label>Vehicle make, model and colour<input name="vehicle" defaultValue={vehicle.data?.vehicle} required minLength={3} maxLength={80}/></label>
          <label>Vehicle type<select name="vehicleType" defaultValue={vehicle.data?.vehicle_type ?? 'car'}><option value="car">Car</option><option value="motorcycle">Motorcycle or scooter</option></select></label>
          <label>Registration plate<input name="plate" defaultValue={vehicle.data?.plate} required maxLength={20} autoComplete="off"/></label>
          <label>Plate issuing region<input name="region" defaultValue={vehicle.data?.registration_region} required pattern="[A-Za-z]{2}(?:-[A-Za-z0-9]{1,3})?"
            placeholder="US-CA or IN-MH" maxLength={6} autoCapitalize="characters"/></label>
          <label>Passenger seats<input name="seats" type="number" min="1" max="6" required defaultValue={vehicle.data?.seat_limit??1}/></label>
          <button className="primary" disabled={command.busy}>{vehicle.data?.state==='rejected'?'Reapply for review':'Save vehicle details'}</button>
        </form>}
      <div className="row-actions">
        {!vehicle.data?.driver_suspended && (vehicle.data?.state === 'approved' || vehicle.data?.state === 'pending') && <Link className="primary" to="/offer/new">Offer a ride</Link>}
        <Link className="secondary" to="/journey/offer">Plan a ride and save a draft</Link>
      </div>
    </section>
    {vehicle.data && <DriverDocumentPanel actor={data.actor.id} canUpload={['pending','approved','rejected'].includes(vehicle.data.state)}/>}
    {vehicle.data?.state==='pending'&&vehicle.data.stage_one_passed&&<p className="notice success" role="status">Stage 1 passed. Stage 2 is awaiting final administrator review.</p>}
    {vehicle.data?.state==='pending'&&!vehicle.data.stage_one_passed&&<section className="panel form-panel section-space"><h2>Optional document comparison</h2>
      <p>Upload your licence, RC and portrait. With your consent we compare your name, face, registration number and vehicle make and model. Licence PDFs need manual review. RC PDFs support up to four pages. An administrator makes the final decision either way.</p>
      <button className="secondary" onClick={async()=>{try{await api('managed/compare',{consent:true});setNotice('Submitted. You can leave this page.');}catch(e){setNotice((e as Error).message);}}}>I consent and submit for comparison</button><p role="status">{notice}</p></section>}
  </div>;
}

export function ManagedOperations({ data }: { data: Bootstrap }) {
  const command = useCommand();
  const canReview = !!data.managed?.canReview;
  const location=useLocation();
  const directory=location.pathname.toLowerCase().replace(/\/$/,'')==='/admin/drivers';
  const [expanded,setExpanded]=useState('');
  const [filter,setFilter]=useState(''),[status,setStatus]=useState('');
  const canOperate = !!data.managed?.canOperate&&!directory;
  const queue = useQuery({ queryKey: ['managed-verification-queue',data.actor?.id], enabled: canReview,
    refetchInterval:30000,queryFn: ({signal}) => api<(ManagedVehicle&{screening?:string})[]>('managed/verification-queue',undefined,undefined,signal) });
  const points = useQuery({ queryKey: ['managed-meeting-points'], enabled: canOperate,
    queryFn: () => api<MeetingPlace[]>('managed/points') });
  const [retired, setRetired] = useState<{ cancelled: number; active: number } | null>(null);
  if (!data.actor) return <Navigate to={'/auth?next='+encodeURIComponent(location.pathname+location.search)} replace/>;
  if (!canReview && !canOperate) return <><PageTitle title="Ride operations" description="An assigned staff role and current MFA are required."/><Link to="/profile">Open account settings</Link></>;
  const visible=queue.data?.filter(v=>(!status||v.state===status||v.screening?.startsWith(status))&&[v.name,v.vehicle,v.plate].join(' ').toLowerCase().includes(filter.toLowerCase().trim()));
  return <><PageTitle title={directory?"Driver directory":"Ride operations"} description={directory?'Review driver applications, vehicle documents and screening results.':'Manage marketplace access and approved meeting points.'}/>
    <Failure value={command.failure || queue.error?.message || points.error?.message}/>
    {canOperate && <div className="community-grid section-space">
      <form className="panel form-panel" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        if (await command.run('managed/add-point',{ label:values.get('label'),
          point:[Number(values.get('longitude')),Number(values.get('latitude'))],evidence:values.get('evidence'),expiry:values.get('expiry') })) form.reset();
      }}>
        <h2>Approve a meeting point</h2>
        <label>Public meeting-point name<input name="label" required minLength={4} maxLength={120}/></label>
        <div className="two-fields equal-fields"><label>Latitude<input name="latitude" type="number" step="any" required/></label>
          <label>Longitude<input name="longitude" type="number" step="any" required/></label></div>
        <label>Field inspection reference<input name="evidence" required minLength={4} maxLength={100}/></label>
        <label>Approval expiry<input name="expiry" type="date" required/></label>
        <button className="primary" disabled={command.busy}>Approve point</button>
      </form>
      <form className="panel form-panel" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const reference = new FormData(form).get('reference');
        if (await command.run('managed/availability',{ open:!data.managed?.open,reference })) form.reset();
      }}>
        <h2>Marketplace availability</h2><p>{data.managed?.open ? 'Accepting new rides and bookings' : 'Closed to new rides and bookings'}</p>
        <p>Record the operator’s decision when opening or closing the marketplace.</p>
        <label>Rollout approval or closure reference<input name="reference" required minLength={10} maxLength={200}/></label>
        <button className="primary" disabled={command.busy}>{data.managed?.open ? 'Close marketplace' : 'Open approved marketplace'}</button>
        <Link className="text-link" to="/admin/safety">Safety intake settings</Link>
      </form>
      <form className="panel form-panel" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        setRetired(null);
        if (!window.confirm('Retire this point and cancel scheduled rides that use it?')) return;
        const result = await command.run<{ cancelled: number; active: number }>('managed/retire-point', {
          id: values.get('point'), reason: values.get('reason'),
        });
        if (result) { setRetired(result); form.reset(); }
      }}>
        <h2>Retire a meeting point</h2>
        <p>Retiring a point cancels scheduled rides that use it and notifies affected drivers and passengers.</p>
        <label>Approved meeting point<select name="point" required defaultValue="">
          <option value="">Choose a point</option>
          {points.data?.map(point => <option value={point.id} key={point.id}>{point.label}</option>)}
        </select></label>
        <label>Reason for retirement<input name="reason" required minLength={8} maxLength={200}/></label>
        <button className="secondary" disabled={command.busy || !points.data?.length}>Retire point</button>
        {retired && <p role="status">Point retired. Scheduled rides cancelled: {retired.cancelled}.
          {retired.active > 0 && ` Follow the safety procedure for ${retired.active} active ${retired.active === 1 ? 'ride' : 'rides'}.`}</p>}
      </form>
    </div>}
    {canReview && <section className="list-stack section-space"><h2>Driver and vehicle queue</h2>
      {queue.isPending && <p role="status">Loading review queue…</p>}
      {queue.data?.length === 0 && <p>No review records.</p>}
      {data.actor?.owner&&<Monitoring actor={data.actor.id}/>}
      <div className="ops-metrics">{['pending','approved','rejected','revoked'].map(state=><span key={state}>{queue.data?.filter(v=>v.state===state).length??'—'}<small>{state}</small></span>)}</div>
      <div className="panel form-panel"><label>Driver, vehicle or plate<input type="search" value={filter} onChange={e=>setFilter(e.target.value)}/></label>
      <label>Review status<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">All drivers</option>{['pending','approved','rejected','revoked','Flagged','Manual review','Checks passed'].map(s=><option key={s}>{s}</option>)}</select></label></div>
      <AdminList key={JSON.stringify([filter,status])} items={visible??[]} empty={queue.data?.length?'No drivers match these filters.':undefined} render={vehicle => <details open={expanded===vehicle.actor_id} onToggle={event=>{const open=event.currentTarget.open;setExpanded(previous=>open?vehicle.actor_id:previous===vehicle.actor_id?'':previous);}} className="panel ops-review review-vehicle-card" key={vehicle.actor_id + vehicle.revision + ":" + vehicle.documents_version}><summary>
        <div className="vehicle-summary-info"><div><h3>{vehicle.name} · {vehicle.vehicle}</h3><p>{vehicle.plate} {vehicle.registration_region} · {vehicle.seat_limit} seats</p></div><span className={'vehicle-review-status '+(vehicle.state==='approved'?'document-status-ready':'')}>{vehicle.state==='pending'?'Review pending':vehicle.state}</span></div>
        <p>Licence name · {vehicle.licence_name||'Not supplied'}</p><small>{vehicle.screening||'Manual review · No comparison submitted'}</small></summary>{expanded===vehicle.actor_id&&<div className="form-panel">
        {vehicle.state==='approved'&&<ReviewerDocuments actor={vehicle.actor_id} revision={vehicle.documents_version} reviewing={false}/>}
        {data.actor?.owner&&vehicle.state === 'pending' && <form className="form-panel review-approval-form" onSubmit={async event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          await command.run('managed/review-vehicle',{ ...findings(form),decision:'approved',id:vehicle.actor_id,revision:vehicle.revision,
            documentsVersion:vehicle.documents_version,documentsReviewed:form.has('documentsReviewed'),aadhaarVerified:form.has('aadhaarVerified'),
            evidence:form.get('evidence'),licence:form.get('licence'),registration:form.get('registration'),insurance:form.get('insurance') });
        }}>
          <ReviewerDocuments actor={vehicle.actor_id} revision={vehicle.documents_version}/>
          <Findings/>
          <p>Compare original documents and vehicle details using the approved review procedure.</p>
          <label>Private review case reference<input name="evidence" minLength={4} maxLength={100} required/></label>
          <div className="review-expiry-fields"><label>Licence expiry<input type="date" name="licence" required/></label>
          <label>Registration expiry<input type="date" name="registration" required/></label>
          <label>Insurance expiry<input type="date" name="insurance" required/></label></div>
          <button className="primary" disabled={command.busy}>Stage 2 · Approve verification</button>
        </form>}
        {data.actor?.owner&&(vehicle.state==='pending'||vehicle.state==='approved')&&<form className="form-panel review-rejection-form" onSubmit={async event => {
          event.preventDefault();
          const form=new FormData(event.currentTarget),reason=form.get('reason');
          if (vehicle.state !== 'approved' || window.confirm('Revoke this vehicle and cancel its open rides?')) {
            await command.run('managed/review-vehicle',{ ...findings(form),decision:vehicle.state === 'pending' ? 'rejected' : 'revoked',
              id:vehicle.actor_id,revision:vehicle.revision,documentsVersion:vehicle.documents_version,reason });
          }
        }}>
          {vehicle.state==='pending'&&<Findings/>}
          {vehicle.state==='pending'?<label>Comment sent to driver · edit before sending<textarea key={vehicle.screening} name="reason" required minLength={8} maxLength={200}
            defaultValue={vehicle.screening?.includes('RC discrepancy')?'Please correct your registration number and vehicle make and model to match the RC, or provide a clearer RC image. Then reapply.':
              vehicle.screening?.includes('RC inconclusive')?'Please provide a clear RC showing the registration number, make and model. Check your vehicle details and reapply.':
              vehicle.screening?.startsWith('Flagged')?'Please check your full licence name and provide clear licence and portrait images, then reapply.':
              'Please review the vehicle details and supporting documents, correct any errors and reapply.'}/></label>:
            <label>Reason for revocation<input name="reason" required minLength={8} maxLength={200}/></label>}
          <button className="secondary" disabled={command.busy}>{vehicle.state === 'pending' ? 'Send comments and request reapplication' : 'Revoke verification'}</button>
        </form>}
        {data.actor?.owner&&<AdminEmail actor={data.actor.id} driverId={vehicle.actor_id}/>}
      </div>}</details>}/>
    </section>}
  </>;
}
