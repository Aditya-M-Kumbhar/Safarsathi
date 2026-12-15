import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Bootstrap } from './api.ts';
import { Failure, formatDate, PageTitle } from './ui.tsx';

const categories: Record<string, string> = { 'unsafe-driving': 'Unsafe driving', harassment: 'Harassment', 'wrong-vehicle': 'Wrong vehicle', other: 'Something else' };
interface Report { id: string; category: string; created_at: string; closed_at: string | null }
interface QueuedReport extends Report { summary: string; booking_id: string | null; managed_booking_id: string | null }

export function Safety({ data }: { data: Bootstrap }) {
  const [query] = useSearchParams();
  const client = useQueryClient();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const retryKey = useRef({ payload: '', key: '' });
  const reports = useQuery({ queryKey: ['safety-reports', data.actor?.id], enabled: !!data.actor,
    queryFn: () => api<Report[]>('safety/reports/me') });
  return <><PageTitle title="Safety centre" description="Emergency help and ride reporting."/>
    <div className="community-grid">
      <section className="panel"><h2>Emergency assistance</h2><p>For immediate danger or urgent medical help, call the emergency number where you are travelling. In India, call 112.</p>
        <a className="primary" href="tel:112">Call 112</a>
        <p><a className="text-link" href="https://www.mha.gov.in/emergency-response-support-system-erss">Emergency response information</a></p></section>
      <section className="panel"><h2>Check your booking</h2><p>Review the pickup details and driver information before your ride.</p>
        <Link className="text-link" to="/my-rides">Open my rides</Link></section>
    </div>
    <section className="panel form-panel section-space"><h2>Report a concern</h2>
      {!data.support.open ? <p>In-app reporting is currently unavailable.</p> :
        !data.actor ? <Link className="secondary" to="/auth?next=%2Fsafety">Sign in to submit a report</Link> :
        <form className="form-panel" onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = Object.fromEntries(new FormData(form));
          setSending(true); setMessage(''); setError('');
          try {
            const payload = { ...fields, ...(query.get('booking') ? { bookingId: query.get('booking') } : {}),
              ...(query.get('managedBooking') ? { managedBookingId: query.get('managedBooking') } : {}) };
            const signature = JSON.stringify(payload);
            if (retryKey.current.payload !== signature) retryKey.current = { payload: signature, key: crypto.randomUUID() };
            await api('safety/reports', payload, retryKey.current.key);
            retryKey.current = { payload: '', key: '' };
            form.reset();
            setMessage('Report received. You can see its status below.');
            await client.invalidateQueries({ queryKey: ['safety-reports'] });
          } catch (failure) { setError((failure as Error).message); }
          finally { setSending(false); }
        }}>
          <label>Type of concern<select name="category">{Object.entries(categories).map(([value, label]) =>
            <option key={value} value={value}>{label}</option>)}</select></label>
          <label>What happened?<textarea name="summary" minLength={12} maxLength={1000} rows={4} required/></label>
          <button className="primary" disabled={sending}>Send report</button>
          {message && <p role="status">{message}</p>}<Failure value={error}/>
        </form>}
      <Failure value={reports.error?.message}/>
      {!!reports.data?.length && <div className="list-stack"><h3>Your reports</h3>
        {reports.data.map(report => <p key={report.id}>{categories[report.category]} · {formatDate(report.created_at)} · {report.closed_at ? 'Reviewed' : 'Received'}</p>)}
      </div>}
      {data.support.canReview || data.support.canConfigure ? <Link className="text-link" to="/admin/safety">Safety operations</Link> : null}
    </section>
  </>;
}

export function SafetyAdmin({ data }: { data: Bootstrap }) {
  const client = useQueryClient();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const permitted = data.support.canReview || data.support.canConfigure;
  const queue = useQuery({ queryKey: ['safety-queue', data.actor?.id], enabled: data.support.canReview,
    queryFn: () => api<QueuedReport[]>('admin/safety/reports') });
  async function update(path: string, body: unknown) {
    setSaving(true); setError('');
    try { await api(path, body); await client.invalidateQueries(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setSaving(false); }
  }
  if (!permitted) return <><PageTitle title="Safety operations" description="Approved staff accounts require multi-factor authentication."/>
    <Link className="secondary" to={data.actor ? '/profile' : '/auth?next=%2Fadmin%2Fsafety'}>{data.actor ? 'Go to profile' : 'Sign in'}</Link></>;
  return <><PageTitle title="Safety operations" description="Review open safety reports and manage staffed intake."/>
    <Failure value={error || queue.error?.message}/>
    {data.support.canConfigure && <form className="panel form-panel" onSubmit={event => {
      event.preventDefault();
      const reason = new FormData(event.currentTarget).get('reason');
      void update('admin/safety/availability', { open: !data.support.open, reason });
    }}><h2>Report intake</h2><p>{data.support.open ? 'Open' : 'Closed'}</p>
      <label>Reason for change<input name="reason" required minLength={8} maxLength={300}/></label>
      <button className="secondary" disabled={saving}>{data.support.open ? 'Close intake' : 'Open staffed intake'}</button>
    </form>}
    {data.support.canReview && <section className="section-space list-stack"><h2>Open reports</h2>
      {queue.isFetching && <p role="status">Loading reports…</p>}
      {queue.data?.length === 0 && <p>No reports are awaiting review.</p>}
      {queue.data?.map(report => <section className="panel list-stack reported-summary" key={report.id}>
        <h3>{categories[report.category]}</h3><p>{formatDate(report.created_at)}</p><p>{report.summary}</p>
        {report.managed_booking_id && <p>Managed booking reference {report.managed_booking_id}</p>}
        <form className="form-panel" onSubmit={event => {
          event.preventDefault();
          const reason = new FormData(event.currentTarget).get('reason');
          void update('admin/safety/reports/' + report.id + '/close', { reason });
        }}><label>Resolution note<input name="reason" required minLength={8} maxLength={300}/></label>
          <button className="secondary" disabled={saving}>Close report</button></form>
      </section>)}
    </section>}
  </>;
}
