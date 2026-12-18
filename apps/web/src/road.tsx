import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, LocateFixed, MapPin } from 'lucide-react';
import { isWorldPoint } from '../../../packages/contracts/point.ts';
import { withinCountryExtent } from '../../../packages/geo/countries.ts';
import type { Point, RoadPlace, RoadRoute, RoadDraft } from '../../../packages/contracts/road.ts';
import type { RoadMatch } from '../../../packages/matching/road.ts';
import { api, type Bootstrap } from './api.ts';
import { JourneyMap } from './map.tsx';
import { browserDate, browserInput, browserInstant, Failure, PageTitle, useCommand } from './ui.tsx';
import { CountrySelect, initialCountry } from './country.tsx';

type Slot = 'pickup' | 'destination' | 'riderOrigin' | 'riderDestination';
export type Field = { text: string; place: RoadPlace | null };
type Fields = Record<Slot, Field>;
const labels: Record<Slot, string> = { pickup: 'Pickup', destination: 'Destination', riderOrigin: 'Passenger pickup', riderDestination: 'Passenger destination' };
const slots = Object.keys(labels) as Slot[];
const emptyFields = (): Fields => ({
  pickup: { text: '', place: null }, destination: { text: '', place: null },
  riderOrigin: { text: '', place: null }, riderDestination: { text: '', place: null },
});
const draftKey = 'safarsathi-pending-journey';
function restoreDraft(path: string): Fields {
  const fields = emptyFields();
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
    if (saved?.path !== path || saved.expires < Date.now()) return fields;
    for (const slot of slots) {
      const place = saved.fields?.[slot]?.place;
      if (typeof place?.id === 'string' && typeof place.label === 'string' && place.label.length <= 300 && isWorldPoint(place.point))
        fields[slot] = { text: place.label, place: { id: place.id, label: place.label, point: place.point } };
    }
  } catch { /* The planner can be used with browser storage disabled. */ }
  return fields;
}

function CoordinateEntry({ label, point, confirm }: {
  label: string; point?: Point; confirm: (point: Point) => boolean;
}) {
  const [latitude, setLatitude] = useState(point ? String(point[1]) : '');
  const [longitude, setLongitude] = useState(point ? String(point[0]) : '');
  const [error, setError] = useState('');
  return <>
    <div className="two-fields equal-fields">
      <label>{label} latitude<input inputMode="decimal" value={latitude} onChange={event => setLatitude(event.target.value)}/></label>
      <label>{label} longitude<input inputMode="decimal" value={longitude} onChange={event => setLongitude(event.target.value)}/></label>
    </div>
    <button type="button" className="secondary" onClick={() => {
      const ok = latitude.trim() && longitude.trim() && confirm([Number(longitude), Number(latitude)]);
      setError(ok ? '' : 'Enter latitude from −90 to 90 and longitude from −180 to 180.');
    }}>Set {label.toLowerCase()}</button>
    <Failure value={error}/>
  </>;
}

export function Address({ label, field, canSearch, picking, locate, country, onText, onSelect, onPick, onCoordinates }: {
  label: string; field: Field; canSearch: boolean; picking: boolean; locate?: () => void; country:string; onText: (text: string) => void;
  onSelect: (value: RoadPlace) => void; onPick: () => void; onCoordinates: (point: Point) => boolean;
}) {
  const [debounced, setDebounced] = useState('');
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const inputId = useId();
  const suggestionsId = inputId + '-suggestions';
  const coordinatesId = inputId + '-coordinates';
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(field.text.trim()), 350);
    return () => clearTimeout(timer);
  }, [field.text]);
  const enabled = focused && canSearch && !field.place && field.text.trim() === debounced && debounced.length >= 3;
  const results = useQuery({ queryKey: ['road-places', country,debounced], enabled, gcTime: 0,
    queryFn: ({ signal }) => api<RoadPlace[]>('road/places', { text: debounced, country:country || undefined }, undefined, signal) });
  const items = enabled ? results.data ?? [] : [];
  const active = items[highlight];
  const point = field.place?.point;
  function confirm(place: RoadPlace) { onSelect(place); setHighlight(-1); setFocused(false); }
  return <div className="address-field">
    <label htmlFor={inputId}>{label}</label>
    <div className="address-box">
      <input id={inputId} value={field.text} autoComplete="off" maxLength={120}
        role="combobox" aria-autocomplete="list" aria-controls={suggestionsId} aria-describedby={point ? coordinatesId : undefined}
        aria-expanded={items.length > 0} aria-activedescendant={active ? suggestionsId + '-' + highlight : undefined}
        placeholder="Enter an address, landmark or neighbourhood"
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={event => { setFocused(true); setHighlight(-1); onText(event.target.value); }}
        onKeyDown={event => {
          if (event.key === 'Escape' && focused) { event.preventDefault(); setFocused(false); setHighlight(-1); }
          if (!items.length) return;
          if (event.key === 'ArrowDown') { event.preventDefault(); setHighlight(index => (index + 1) % items.length); }
          if (event.key === 'ArrowUp') { event.preventDefault(); setHighlight(index => (index <= 0 ? items.length : index) - 1); }
          if (event.key === 'Enter') { event.preventDefault(); confirm(active ?? items[0]); }
        }}/>
      {point && <small className="address-coordinates" id={coordinatesId} role="status">{field.place?.id.startsWith('pin:') ? 'Pin set' : 'Location set'}{' · '}
        Lat {point[1].toFixed(6)} · Lng {point[0].toFixed(6)}</small>}
    </div>
    {enabled && results.isFetching && <small role="status">Searching addresses…</small>}
    <ul className="suggestions" role="listbox" id={suggestionsId} aria-label={label + ' suggestions'} hidden={!items.length}>
      {items.map((place, index) => <li key={place.id} role="presentation"><button type="button" tabIndex={-1}
        role="option" id={suggestionsId + '-' + index} aria-selected={highlight === index}
        onPointerDown={event => event.preventDefault()} onClick={() => confirm(place)}>{place.label}</button></li>)}
    </ul>
    {enabled && results.data?.length === 0 && <small>No addresses found. Try a nearby landmark or a different spelling.</small>}
    {enabled && <Failure value={results.error?.message}/>}
    <details className="manual-pins">
      <summary>Other ways to set {label.toLowerCase()}</summary>
      <div className="address-actions">
      <button type="button" className="secondary" aria-label={'Pick ' + label.toLowerCase() + ' on map'} aria-pressed={picking} onClick={onPick}>
        <MapPin size={16}/>{picking ? 'Selecting on map' : 'Pick on map'}
      </button>
      {locate && <button type="button" className="secondary" onClick={locate}><LocateFixed size={16}/> Use my location</button>}
      </div>
      <CoordinateEntry key={field.place ? field.place.id + ':' + point?.join(',') : 'empty'}
        label={label} point={point} confirm={onCoordinates}/>
    </details>
  </div>;
}

const distance = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const km = (metres: number) => distance.format(metres / 1000);
const mins = (seconds: number) => Math.ceil(seconds / 60);
function Attribution() {
  return <p className="provider-attribution">Powered by <a href="https://www.geoapify.com/">Geoapify</a> ·
    {' '}<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a></p>;
}

export function RoadFinder({ data, home = false, offer = false }: { data: Bootstrap; home?: boolean; offer?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [fields, setFields] = useState(() => restoreDraft(location.pathname));
  const [country,setCountry] = useState(initialCountry);
  const [picking, setPicking] = useState<Slot | null>(null);
  const [departure, setDeparture] = useState(() => browserInput(new Date(Date.now()+3600000)));
  const [ready, setReady] = useState(() => browserInput(new Date(Date.now()+3600000)));
  const [seats, setSeats] = useState(1);
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [route, setRoute] = useState<RoadRoute | null>(null);
  const [comparison, setComparison] = useState<{ matches: RoadMatch[]; partial: boolean; reason?: string } | null>(null);
  const [selected, setSelected] = useState<RoadMatch | null>(null);
  const lines: Point[][] = selected?.path || route?.lines || [];
  const start = fields.pickup.place;
  const end = fields.destination.place;
  const riderOrigin = fields.riderOrigin.place;
  const riderDestination = fields.riderDestination.place;
  const canRoute = !!data.actor && data.roadPreview;
  const logIn = '/auth?next=' + encodeURIComponent(location.pathname);
  const command = useCommand();
  const drafts = useQuery({ queryKey: ['road-drafts', data.actor?.id], enabled: offer && !!data.actor,
    queryFn: () => api<RoadDraft[]>('me/road-drafts') });

  useEffect(() => {
    if (!data.actor) return;
    try { sessionStorage.removeItem(draftKey); } catch { /* Browser storage is optional. */ }
  }, [data.actor]);

  function clearResult() { setRoute(null); setComparison(null); setSelected(null); }
  function signInWithPlaces() {
    try { sessionStorage.setItem(draftKey, JSON.stringify({ path: location.pathname, expires: Date.now() + 600000, fields })); }
    catch { /* Sign-in remains available without browser storage. */ }
    navigate(logIn);
  }
  function select(slot: Slot, place: RoadPlace) {
    setFields(value => ({ ...value, [slot]: { text: place.label, place } }));
    setPicking(null);
    setError('');
    clearResult();
  }
  function selectPoint(slot: Slot, raw: Point) {
    if (!isWorldPoint(raw)) { setError('Choose valid latitude and longitude.'); return false; }
    if (!withinCountryExtent(country,raw)) { setError('Choose a location within the selected country.'); return false; }
    select(slot, { id: 'pin:' + raw.join(','), label: fields[slot].text.trim() || labels[slot] + ' pin', point: raw });
    return true;
  }
  function locate() {
    if (!navigator.geolocation) { setError('Location is unavailable in this browser. You can place a pin instead.'); return; }
    navigator.geolocation.getCurrentPosition(({ coords }) => selectPoint('pickup', [coords.longitude, coords.latitude]),
      () => setError('Your location could not be read. You can place a pin instead.'), { timeout: 8000, maximumAge: 30000 });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!start || !end || !canRoute || (comparing && (!riderOrigin || !riderDestination))) return;
    setBusy(true); setPicking(null); setError(''); clearResult();
    try {
      const driver = { origin: start.point, destination: end.point };
      if (comparing && riderOrigin && riderDestination) {
        const result = await api<NonNullable<typeof comparison>>('road/compare', {
          driver: { ...driver, departure: browserInstant(departure) },
          passenger: { origin: riderOrigin.point, destination: riderDestination.point, ready: browserInstant(ready) },
        });
        setComparison(result);
        setSelected(result.matches[0] || null);
      } else setRoute(await api<RoadRoute>('road/preview', driver));
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  function address(slot: Slot) {
    return <Address label={labels[slot]} field={fields[slot]} canSearch={data.roadPreview} picking={picking === slot} country={country}
      locate={slot === 'pickup' ? locate : undefined}
      onText={text => { setFields(value => ({ ...value, [slot]: { text, place: null } })); clearResult(); }}
      onSelect={place => select(slot, place)}
      onPick={() => { setError(''); setPicking(value => value === slot ? null : slot); }}
      onCoordinates={point => selectPoint(slot, point)}/>;
  }
  const pins = (comparing && !selected ? [start, end, riderOrigin, riderDestination] : [start, end])
    .flatMap(place => place ? [place.point] : []);
  return <>
    {home ? <div className="hero-heading"><h1>Find your next carpool</h1><p>Choose your pickup and destination.</p></div> :
      <PageTitle title={offer ? 'Plan a ride to offer' : 'Plan a journey'} description="Search addresses worldwide or place pins on the street map."/>}
    <div className="journey-grid">
      <section className="search-panel">
        <nav className="trip-tabs" aria-label="Choose a journey action">
          <NavLink end to="/find" className={!offer ? 'selected' : ''}>Find a ride</NavLink>
          <NavLink end to="/offer/new" className={offer ? 'selected' : ''}>Offer a ride</NavLink>
        </nav>
        <form className="search-form" onSubmit={submit}>
          <fieldset className="journey-fields" disabled={busy}>
            <legend>{comparing ? 'Driver’s journey' : 'Your journey'}</legend>
            <CountrySelect country={country} onChange={value=>{ setCountry(value);setFields(emptyFields());setPicking(null);clearResult(); }}/>
            {address('pickup')}{address('destination')}
            {canRoute && <label className="check"><input type="checkbox" checked={comparing} onChange={event => { setComparing(event.target.checked); setPicking(null); clearResult(); }}/>
              Compare with a second journey</label>}
            {comparing && !offer && <label>Driver departs<input type="datetime-local" value={departure} onChange={event => { setDeparture(event.target.value); clearResult(); }} required/></label>}
          </fieldset>
          {comparing && <fieldset className="journey-fields" disabled={busy}>
            <legend>Passenger’s journey</legend>
            {address('riderOrigin')}{address('riderDestination')}
            <label>Passenger ready at<input type="datetime-local" value={ready} onChange={event => { setReady(event.target.value); clearResult(); }} required/></label>
          </fieldset>}
          {canRoute ? <button className="primary wide" disabled={busy || !!picking || !start || !end || (comparing && (!riderOrigin || !riderDestination))}>
            {busy ? 'Calculating…' : comparing ? 'Compare journeys' : 'Preview road route'} <ArrowRight className="end-icon" size={17}/>
          </button> : data.roadPreview ? <button type="button" className="primary wide" disabled={!!picking || !start || !end} onClick={signInWithPlaces}>Sign in to preview route <ArrowRight size={17}/></button> :
            <p className="booking-note">Map pins and coordinates are available. Address search and road estimates are pending provider setup.</p>}
          {picking && <p role="status">Select {labels[picking].toLowerCase()} on the map.</p>}
          <Failure value={error}/>
          {data.roadPreview && <Attribution/>}
        </form>
        {offer && <section className="draft-controls" aria-label="Offer draft">
          <div className="two-fields">
            <label>Departure<input type="datetime-local" value={departure} onChange={event => { setDeparture(event.target.value); setDraftNote(''); }}/></label>
            <label>Seats<select value={seats} onChange={event => { setSeats(Number(event.target.value)); setDraftNote(''); }}>
              {[1,2,3,4,5,6].map(number => <option key={number}>{number}</option>)}</select></label>
          </div>
          <button type="button" className="secondary wide" disabled={!start || !end || !departure || command.busy} onClick={async () => {
            if (!start || !end || !departure) return;
            if (!data.actor) { signInWithPlaces(); return; }
            setDraftNote('');
            const saved = await command.run('road-draft/create', { origin: start, destination: end, departure: browserInstant(departure), seats });
            if (saved) setDraftNote('Journey saved to your private drafts.');
          }}>{data.actor ? 'Save private draft' : 'Sign in to save a draft'}</button>
          {draftNote && <p role="status">{draftNote}</p>}
          <Failure value={command.failure}/>
        </section>}
      </section>
      <JourneyMap realLines={lines} pins={selected ? [] : pins} styleUrl={data.mapStyle} heading="Journey map" country={country}
        caption={lines.length ? 'Estimated road route' : 'Street map'}
        selection={picking ? { label: labels[picking], point: fields[picking].place?.point,
          onPick: point => selectPoint(picking, point), onCancel: () => setPicking(null) } : null}/>
    </div>
    {route && <section className="panel section-space" aria-live="polite"><h2>Route estimate</h2>
      <p>{km(route.metres)} km · {mins(route.seconds)} min driving</p><Attribution/></section>}
    {comparison && <section className="panel section-space" aria-live="polite"><h2>Suggested connections</h2>
      {comparison.reason === 'NO_VETTED_MEETING_POINTS' ? <p>There are no approved pickup or drop-off points for this comparison yet.</p> :
        !comparison.matches.length && <p>No connections fit the walking, timing, and detour limits.</p>}
      {comparison.partial && <p>Only the nearest eligible combinations were checked.</p>}
      <div className="list-stack">{comparison.matches.map(match => <article key={match.pickup.id + match.dropoff.id} className="ride-row">
        <div><h3>{match.pickup.label} → {match.dropoff.label}</h3><p>{browserDate(new Date(match.pickupAt * 1000).toISOString())} · {match.walkingMetres} m walking · {mins(match.driverExtraSeconds)} min extra driving and stops</p></div>
        <button type="button" className="secondary" onClick={() => setSelected(match)}>Show route</button>
      </article>)}</div><Attribution/>
    </section>}
    {offer && data.actor && <section className="section-space"><h2>Private journey drafts</h2>
      <Failure value={drafts.error?.message}/>
      {drafts.isPending && <p role="status">Loading drafts…</p>}
      {drafts.data?.length === 0 && <p>Choose two locations and save a draft to return to it later.</p>}
      <div className="list-stack">{drafts.data?.map(draft => <article key={draft.id} className="ride-row">
        <div><h3>{draft.origin.label} → {draft.destination.label}</h3><p>{browserDate(draft.departure)} · {draft.seats} {draft.seats === 1 ? 'seat' : 'seats'}</p></div>
        <div className="row-actions"><button type="button" className="secondary" onClick={() => {
          setFields(value => ({ ...value, pickup: { text: draft.origin.label, place: draft.origin },
            destination: { text: draft.destination.label, place: draft.destination } }));
          setSeats(draft.seats); clearResult(); setPicking(null); setDraftNote('Locations loaded into the planner.');
          setDeparture(browserInput(new Date(draft.departure)));
          document.querySelector('.search-panel')?.scrollIntoView({ block: 'nearest' });
        }}>Load locations</button><button type="button" className="secondary" disabled={command.busy} onClick={() => {
          if (window.confirm('Remove this private draft?')) void command.run('road-draft/remove', { id: draft.id });
        }}>Remove</button></div>
      </article>)}</div>{!!drafts.data?.length && <Attribution/>}
    </section>}
    {!home && !data.managed?.open && <p className="booking-note">Real ride booking is currently closed.</p>}
    {home && <div className="section-heading section-space"><div><h2>Carpool communities</h2><p>Find people who travel the same way.</p></div>
      <Link className="text-link" to="/communities">Browse communities <ArrowRight size={16}/></Link></div>}
  </>;
}
