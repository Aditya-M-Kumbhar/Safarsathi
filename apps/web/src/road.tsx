import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, MapPin } from 'lucide-react';
import type { Point, RoadPlace, RoadRoute } from '../../../packages/contracts/road.ts';
import type { RoadMatch } from '../../../packages/matching/road.ts';
import { api, type Bootstrap } from './api.ts';
import { JourneyMap } from './map.tsx';
import { Failure, formatDate, instant, localInput, PageTitle } from './ui.tsx';

function Address({ label, value, onSelect }: { label: string; value: RoadPlace | null; onSelect: (value: RoadPlace | null) => void }) {
  const [text, setText] = useState(value?.label || '');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(text.trim()), 350);
    return () => clearTimeout(timer);
  }, [text]);
  const enabled = !value && text.trim() === debounced && debounced.length >= 3;
  const results = useQuery({ queryKey: ['road-places', debounced], enabled, gcTime: 0,
    queryFn: ({ signal }) => api<RoadPlace[]>('road/places', { text: debounced }, undefined, signal) });
  return <div className="address-field">
    <label>{label}<input value={text} autoComplete="off" maxLength={120} placeholder="Enter an address or landmark"
      onChange={event => { setText(event.target.value); onSelect(null); }}/></label>
    {enabled && results.isFetching && <small role="status">Searching addresses…</small>}
    {enabled && results.data && (results.data.length ? <ul className="suggestions" aria-label={label + ' suggestions'}>
      {results.data.map(place => <li key={place.id}><button type="button" onClick={() => { setText(place.label); onSelect(place); }}>
        <MapPin size={15} aria-hidden="true"/>{place.label}</button></li>)}
    </ul> : <small>No results in the Pune service area.</small>)}
    {enabled && <Failure value={results.error?.message}/>}
  </div>;
}
const distance = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const km = (metres: number) => distance.format(metres / 1000);
const mins = (seconds: number) => Math.ceil(seconds / 60);

export function RoadFinder({ data, home = false, offer = false }: { data: Bootstrap; home?: boolean; offer?: boolean }) {
  const location = useLocation();
  const [start, setStart] = useState<RoadPlace | null>(null);
  const [end, setEnd] = useState<RoadPlace | null>(null);
  const [riderOrigin, setRiderOrigin] = useState<RoadPlace | null>(null);
  const [riderDestination, setRiderDestination] = useState<RoadPlace | null>(null);
  const [departure, setDeparture] = useState(localInput(1));
  const [ready, setReady] = useState(localInput(1));
  const [mode, setMode] = useState<'preview' | 'compare'>('preview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [route, setRoute] = useState<RoadRoute | null>(null);
  const [comparison, setComparison] = useState<{ matches: RoadMatch[]; partial: boolean; reason?: string } | null>(null);
  const [selected, setSelected] = useState<RoadMatch | null>(null);
  const lines: Point[][] = selected?.path || route?.lines || [];
  const logIn = '/auth?next=' + encodeURIComponent(location.pathname);
  const allowed = !!data.actor && data.roadPreview;
  const comparing = mode === 'compare';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!start || !end || !allowed) return;
    setBusy(true); setError(''); setRoute(null); setComparison(null); setSelected(null);
    try {
      const driver = { origin: start.point, destination: end.point };
      if (comparing && riderOrigin && riderDestination) {
        const result = await api<NonNullable<typeof comparison>>('road/compare', {
          driver: { ...driver, departure: instant(departure) },
          passenger: { origin: riderOrigin.point, destination: riderDestination.point, ready: instant(ready) },
        });
        setComparison(result);
        setSelected(result.matches[0] || null);
      } else setRoute(await api<RoadRoute>('road/preview', driver));
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <>
    {home ? <div className="hero-heading"><h1>Carpool in Pune</h1><p>Plan a journey and see where your routes meet.</p></div> :
      <PageTitle title={offer ? 'Plan a ride to offer' : 'Plan a journey'} description="Choose addresses inside the Pune service area."/>}
    <div className="journey-grid">
      <section className="search-panel">
        {!allowed ? <div className="list-stack"><h2>Plan your route</h2>
          {!data.roadPreview ? <p>Road routing is unavailable in this environment.</p> :
            <><p>Sign in to look up addresses and compare routes.</p><Link className="primary" to={logIn}>Sign in <ArrowRight size={17}/></Link></>}
        </div> : <>
          <div className="trip-tabs" aria-label="Journey planner mode">
            <button type="button" className={mode === 'preview' ? 'selected' : ''} aria-pressed={!comparing} disabled={busy} onClick={() => setMode('preview')}>Route preview</button>
            <button type="button" className={comparing ? 'selected' : ''} aria-pressed={comparing} disabled={busy} onClick={() => setMode('compare')}>Compare trips</button>
          </div>
          <form className="search-form" onSubmit={submit}>
            <fieldset className="journey-fields" disabled={busy}>
              <legend>{comparing ? 'Driver’s journey' : 'Your journey'}</legend>
              <Address label="Start" value={start} onSelect={setStart}/>
              <Address label="Destination" value={end} onSelect={setEnd}/>
              {comparing && <label>Driver departs<input type="datetime-local" value={departure} onChange={event => setDeparture(event.target.value)} required/></label>}
            </fieldset>
            {comparing && <fieldset className="journey-fields" disabled={busy}>
              <legend>Passenger’s journey</legend>
              <Address label="Passenger pickup area" value={riderOrigin} onSelect={setRiderOrigin}/>
              <Address label="Passenger destination" value={riderDestination} onSelect={setRiderDestination}/>
              <label>Passenger ready at<input type="datetime-local" value={ready} onChange={event => setReady(event.target.value)} required/></label>
            </fieldset>}
            <button className="primary wide" disabled={busy || !start || !end || (comparing && (!riderOrigin || !riderDestination))}>
              {busy ? 'Calculating…' : comparing ? 'Compare journeys' : 'Find route'} <ArrowRight className="end-icon" size={17}/>
            </button>
            <Failure value={error}/>
          </form>
        </>}
        {!data.bookingsOpen && <p className="booking-note">Ride booking will open after pilot approval.</p>}
      </section>
      <JourneyMap places={[]} path={[]} realLines={lines} styleUrl={data.mapStyle} heading="Pune" caption={lines.length ? 'Estimated road route' : 'Journey map'}/>
    </div>
    {route && <section className="panel section-space" aria-live="polite"><h2>Route estimate</h2>
      <p>{km(route.metres)} km · {mins(route.seconds)} min driving</p><p>Routing by Geoapify. Actual travel times vary.</p></section>}
    {comparison && <section className="panel section-space" aria-live="polite"><h2>Suggested connections</h2>
      {comparison.reason === 'NO_VETTED_MEETING_POINTS' ? <p>There are no approved pickup or drop-off points for this comparison yet.</p> :
        !comparison.matches.length && <p>No connections fit the walking, timing, and detour limits.</p>}
      {comparison.partial && <p>Only the nearest eligible combinations were checked.</p>}
      <div className="list-stack">{comparison.matches.map(match => <article key={match.pickup.id + match.dropoff.id} className="ride-row">
        <div><h3>{match.pickup.label} → {match.dropoff.label}</h3><p>{formatDate(new Date(match.pickupAt * 1000).toISOString())} · {match.walkingMetres} m walking · {mins(match.driverExtraSeconds)} min extra driving and stops</p></div>
        <button type="button" className="secondary" onClick={() => setSelected(match)}>Show route</button>
      </article>)}</div>
    </section>}
  </>;
}
