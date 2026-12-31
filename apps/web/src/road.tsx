import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Crosshair as LocateFixed, MapPin, CaretDown as ChevronDown, X } from '@phosphor-icons/react';
import { isWorldPoint } from '../../../packages/contracts/point.ts';
import { withinCountryExtent } from '../../../packages/geo/countries.ts';
import type { Point, RoadPlace, RoadRoute, RoadDraft } from '../../../packages/contracts/road.ts';
import type { RoadMatch } from '../../../packages/matching/road.ts';
import { api, type Bootstrap } from './api.ts';
import { JourneyMap } from './map.tsx';
import { browserDate, browserInput, browserInstant, Failure, useCommand } from './ui.tsx';
import { PlannerSheet, revealJourneyMap } from './planner-sheet.tsx';
import { CountrySelect, initialCountry } from './country.tsx';

type Slot = 'pickup' | 'destination' | 'riderOrigin' | 'riderDestination';
export type Field = { text: string; place: RoadPlace | null };
export function useRoadRoute(start:RoadPlace|null,end:RoadPlace|null,enabled:boolean,departure?:string) {
  const distinct=!!start && !!end && start.point.some((value,index)=>value!==end.point[index]);
  return useQuery({queryKey:['road-route',start?.point,end?.point,departure],enabled:enabled && distinct,
    staleTime:120000,retry:false,refetchOnWindowFocus:false,
    queryFn:({signal})=>api<RoadRoute>('road/preview',{origin:start!.point,destination:end!.point,departure},undefined,signal)});
}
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
  return <div className="coordinate-entry">
    <div className="two-fields equal-fields">
      <label>{label} latitude<input inputMode="decimal" value={latitude} onChange={event => setLatitude(event.target.value)}/></label>
      <label>{label} longitude<input inputMode="decimal" value={longitude} onChange={event => setLongitude(event.target.value)}/></label>
    </div>
    <button type="button" className="secondary" disabled={!latitude.trim() || !longitude.trim()} onClick={() => {
      const ok = latitude.trim() && longitude.trim() && confirm([Number(longitude), Number(latitude)]);
      setError(ok ? '' : 'Enter latitude from −90 to 90 and longitude from −180 to 180.');
    }}>Set {label.toLowerCase()}</button>
    <Failure value={error}/>
  </div>;
}

export function Address({ label, field, canSearch, picking, locate, country, onText, onSelect, onPick, onCoordinates }: {
  label: string; field: Field; canSearch: boolean; picking: boolean; locate?: boolean; country:string; onText: (text: string) => void;
  onSelect: (value: RoadPlace) => void; onPick: () => void; onCoordinates: (point: Point) => boolean;
}) {
  const [debounced, setDebounced] = useState('');
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [locating,setLocating]=useState(false);
  const [locationError,setLocationError]=useState('');
  const locationRequest=useRef(0);
  const inputId = useId();
  const suggestionsId = inputId + '-suggestions';
  const coordinatesId = inputId + '-coordinates';
  useEffect(()=>{
    setLocating(false); setLocationError('');
    return ()=>{ locationRequest.current++; };
  },[country,field.text,field.place,picking]);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(field.text.trim()), 350);
    return () => clearTimeout(timer);
  }, [field.text]);
  const enabled = focused && canSearch && !field.place && field.text.trim() === debounced && debounced.length >= 3;
  const results = useQuery({ queryKey: ['road-places', country,debounced.toLowerCase()], enabled, gcTime: 180000, staleTime: 60000, retry:false, refetchOnWindowFocus:false,
    queryFn: ({ signal }) => api<RoadPlace[]>('road/places', { text: debounced, country:country || undefined }, undefined, signal) });
  const items = enabled ? results.data ?? [] : [];
  const active = items[highlight];
  const point = field.place?.point;
  function confirm(place: RoadPlace) { onSelect(place); setHighlight(-1); setFocused(false); }
  function useCurrentLocation() {
    setLocationError('');
    if (!navigator.geolocation) { setLocationError('Current location is unavailable. Choose a place on the map.'); return; }
    const request=++locationRequest.current;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({coords})=>{
      if (request!==locationRequest.current) return;
      setLocating(false);
      const point:Point=[coords.longitude,coords.latitude];
      if (!isWorldPoint(point) || !withinCountryExtent(country,point)) { setLocationError('Your location is outside the selected country.'); return; }
      confirm({id:'pin:'+point.join(','),label:'Current location',point});
    },()=>{
      if (request!==locationRequest.current) return;
      setLocating(false); setLocationError('Could not get your location. Allow location access or pick on the map.');
    },{enableHighAccuracy:true,timeout:12000,maximumAge:30000});
  }
  return <div className="address-field">
    <label className="address-label" htmlFor={inputId}>{label}</label>
    <div className="address-box">
      <div className="address-input"><span aria-hidden="true" className={"endpoint-mark"+(/destination|drop-off/i.test(label)?" destination-mark":"")}/>
      <input id={inputId} value={field.text} autoComplete="off" maxLength={120}
        role="combobox" aria-autocomplete="list" aria-controls={suggestionsId} aria-describedby={point ? coordinatesId : undefined}
        aria-expanded={items.length > 0} aria-activedescendant={active ? suggestionsId + '-' + highlight : undefined}
        placeholder="Search address or landmark"
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={event => { setFocused(true); setHighlight(-1); onText(event.target.value); }}
        onKeyDown={event => {
          if (event.key === 'Escape' && focused) { event.preventDefault(); setFocused(false); setHighlight(-1); }
          if (!items.length) return;
          if (event.key === 'ArrowDown') { event.preventDefault(); setHighlight(index => (index + 1) % items.length); }
          if (event.key === 'ArrowUp') { event.preventDefault(); setHighlight(index => (index <= 0 ? items.length : index) - 1); }
          if (event.key === 'Enter') { event.preventDefault(); confirm(active ?? items[0]); }
        }}/>{field.text && <button type="button" className="clear-address" aria-label={'Clear '+label.toLowerCase()} onClick={()=>{setHighlight(-1);onText('');}}><X size={16}/></button>}
        <div className="address-input-actions">
          {locate && <button type="button" className="location-action" title="Use current location" aria-label="Use current location" disabled={locating} onClick={useCurrentLocation}>
            <LocateFixed size={20}/><span className="sr-only">{locating?'Locating…':'Use current location'}</span>
          </button>}
          <button type="button" className="location-action" title="Pick on map" aria-label={'Pick ' + label.toLowerCase() + ' on map'} aria-pressed={picking} onClick={onPick}>
            <MapPin size={20}/><span className="sr-only">{picking ? 'Selecting on map' : 'Pick on map'}</span>
          </button>
        </div>
      </div>
      {point && <small className="address-coordinates" id={coordinatesId} role="status">{field.place?.id.startsWith('pin:') ? 'Pin set' : 'Location set'}{' · '}
        Lat {point[1].toFixed(6)} · Lng {point[0].toFixed(6)}</small>}
    </div>
    {enabled && results.isFetching && <small role="status">Searching addresses…<span className="suggestion-skeleton" aria-hidden="true"/></small>}
    <ul className="suggestions" role="listbox" id={suggestionsId} aria-label={label + ' suggestions'} hidden={!items.length}>
      {items.map((place, index) => <li key={place.id} role="presentation"><button type="button" tabIndex={-1}
        role="option" id={suggestionsId + '-' + index} aria-selected={highlight === index}
        onPointerDown={event => event.preventDefault()} onClick={() => confirm(place)}>{place.label}</button></li>)}
    </ul>
    {enabled && results.data?.length === 0 && <small>No addresses found. Try a nearby landmark or a different spelling.</small>}
    {enabled && results.isError && <small role="alert">Address search is unavailable. Pick a point on the map or enter coordinates.</small>}
    <Failure value={locationError}/>
    <details className="manual-pins">
      <summary title="Enter coordinates" aria-label={'Enter '+label.toLowerCase()+' coordinates'}>Enter coordinates <ChevronDown size={15} aria-hidden="true"/></summary>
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
  const [comparison, setComparison] = useState<{ matches: RoadMatch[]; partial: boolean; reason?: string } | null>(null);
  const [selected, setSelected] = useState<RoadMatch | null>(null);
  const start = fields.pickup.place;
  const end = fields.destination.place;
  const riderOrigin = fields.riderOrigin.place;
  const riderDestination = fields.riderDestination.place;
  const canRoute = !!data.actor && data.roadPreview;
  const routeQuery=useRoadRoute(start,end,data.roadPreview && !picking && !comparing,
    offer&&Number.isFinite(Date.parse(departure))?browserInstant(departure):undefined);
  const route=comparing ? null : routeQuery.data;
  const lines: Point[][] = selected?.path || route?.lines || [];
  const logIn = '/auth?next=' + encodeURIComponent(location.pathname);
  const command = useCommand();
  const drafts = useQuery({ queryKey: ['road-drafts', data.actor?.id], enabled: offer && !!data.actor,
    queryFn: () => api<RoadDraft[]>('me/road-drafts') });

  useEffect(() => {
    if (!data.actor) return;
    try { sessionStorage.removeItem(draftKey); } catch { /* Browser storage is optional. */ }
  }, [data.actor]);

  function clearResult() { setComparison(null); setSelected(null); }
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
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!start || !end || !data.roadPreview || (comparing && (!canRoute || !riderOrigin || !riderDestination))) return;
    if (!comparing) {
      if (route) revealJourneyMap();
      else if (!routeQuery.isFetching) await routeQuery.refetch();
      return;
    }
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
      }
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  function address(slot: Slot) {
    return <Address label={labels[slot]} field={fields[slot]} canSearch={data.roadPreview} picking={picking === slot} country={country}
      locate={slot === 'pickup'}
      onText={text => { setFields(value => ({ ...value, [slot]: { text, place: null } })); clearResult(); }}
      onSelect={place => select(slot, place)}
      onPick={() => { setError(''); setPicking(value => value === slot ? null : slot); }}
      onCoordinates={point => selectPoint(slot, point)}/>;
  }
  const pins = (comparing && !selected ? [start, end, riderOrigin, riderDestination] : [start, end])
    .flatMap(place => place ? [place.point] : []);
  return <>
    <div className="journey-grid planner-workspace">
      <PlannerSheet><section className="search-panel">
        <h1 className="planner-title">{home ? "Find a ride" : offer ? "Plan a ride to offer" : "Plan a journey"}</h1>
        <nav className="trip-tabs" aria-label="Choose a journey action">
          <NavLink end to="/find" className={!offer ? 'selected' : ''} aria-label="Find a ride">Find</NavLink>
          <NavLink end to="/offer/new" className={offer ? 'selected' : ''} aria-label="Offer a ride">Offer</NavLink>
        </nav>
        <form className="search-form" onSubmit={submit}>
          <fieldset className="journey-fields" disabled={busy}>
            <legend>{comparing ? 'Driver’s journey' : 'Your journey'}</legend>
            <CountrySelect country={country} onChange={value=>{ setCountry(value);setFields(emptyFields());setPicking(null);clearResult(); }}/>
            <div className="connected-addresses">{address('pickup')}{address('destination')}</div>
            {canRoute && <label className="check"><input type="checkbox" checked={comparing} onChange={event => { setComparing(event.target.checked); setPicking(null); clearResult(); }}/>
              Compare with a second journey</label>}
            {comparing && !offer && <label>Driver departs<input type="datetime-local" value={departure} onChange={event => { setDeparture(event.target.value); clearResult(); }} required/></label>}
          </fieldset>
          {comparing && <fieldset className="journey-fields" disabled={busy}>
            <legend>Passenger’s journey</legend>
            {address('riderOrigin')}{address('riderDestination')}
            <label>Passenger ready at<input type="datetime-local" value={ready} onChange={event => { setReady(event.target.value); clearResult(); }} required/></label>
          </fieldset>}
          {data.roadPreview ? <button className="primary wide" disabled={busy || routeQuery.isFetching || !!picking || !start || !end || (comparing && (!riderOrigin || !riderDestination))}>
            {busy || routeQuery.isFetching ? 'Calculating…' : comparing ? 'Compare journeys' : route ? 'View route on map' : routeQuery.isError ? 'Retry road route' : 'Preview road route'} <ArrowRight className="end-icon" size={17}/>
          </button> :
            <p className="booking-note">Choose locations directly on the map or enter coordinates.</p>}
          {picking && <p role="status">Select {labels[picking].toLowerCase()} on the map.</p>}
          <Failure value={error}/>
          {!comparing && <Failure value={routeQuery.error?.message}/>}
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
      </section></PlannerSheet>
      <JourneyMap realLines={lines} pins={selected ? [] : pins} styleUrl={data.mapStyle} heading="Journey map" country={country}
        routeSummary={route?`${km(route.metres)} km · ${mins(route.seconds)} min`:undefined}
        caption={route ? `${km(route.metres)} km · ${mins(route.seconds)} min` : lines.length ? 'Estimated road route' : routeQuery.isFetching ? 'Calculating route…' : 'Street map'}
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
