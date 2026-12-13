import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from './api.ts';
import { Failure } from './ui.tsx';

export function AccountSecurity({ account }: { account: string }) {
  const client = useQueryClient();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const factors = useQuery({ queryKey: ['mfa', account],
    queryFn: () => api<{ verified: boolean; assurance: string }>('auth/mfa') });
  return <section className="panel form-panel section-space"><h2>Account security</h2>
    {factors.isPending && <p role="status">Loading security settings…</p>}
    <Failure value={error || factors.error?.message}/>
    {factors.data?.assurance === 'aal2' ? <><p>Multi-factor authentication is active for this session.</p><Link className="text-link" to="/admin/safety">Staff workspace</Link></> :
      factors.data && <>
      {secret && <p>Add this setup key to your authenticator app, then enter the six-digit code. <strong className="setup-key">{secret}</strong></p>}
      {!factors.data.verified && !secret ? <button type="button" className="secondary" disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try { setSecret((await api<{ secret: string }>('auth/mfa/enroll', {})).secret); }
        catch (failure) { setError((failure as Error).message); }
        finally { setBusy(false); }
      }}>Set up an authenticator</button> :
      <form className="form-panel" onSubmit={async event => {
        event.preventDefault();
        const code = new FormData(event.currentTarget).get('code');
        setBusy(true); setError('');
        try {
          await api('auth/mfa/verify', { code });
          setSecret('');
          await client.invalidateQueries();
        } catch (failure) { setError((failure as Error).message); }
        finally { setBusy(false); }
      }}>
        <label>Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required/></label>
        <button className="primary" disabled={busy}>Verify code</button>
      </form>}
    </>}
  </section>;
}
