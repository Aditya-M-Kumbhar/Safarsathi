import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowDownUp, ArrowRight, ArrowUpRight, CarFront, Globe2, MapPin, Route, Search } from 'lucide-react';
import { shortestPath, type Path } from '../../../packages/geo/index.ts';
import { fixtureEdges } from '../../../packages/test-fixtures/index.ts';
import { scheduledDates } from '../../../packages/geo/schedules.ts';
import { api, type Bootstrap, type Match, type Results } from './api.ts';
import { CommunityCard } from './groups.tsx';
import { JourneyMap } from './map.tsx';
import { Empty, Failure, formatDate, instant, localInput, name, PageTitle, PlaceField, useCommand } from './ui.tsx';

function SeatSelect({ value, change }: { value: number; change: (value: number) => void }) {
  return <label>Seats <select value={value} onChange={event => change(Number(event.target.value))}>
    {[1, 2, 3, 4, 5, 6].map(number => <option key={number}>{number}</option>)}
  </select></label>;
}

export function Finder({ data, home = false }: { data: Bootstrap; home?: boolean }) {
  const query = new URLSearchParams(useLocation().search);
  const [origin, setOrigin] = useState(query.get('origin') || 'wakad');
  const [destination, setDestination] = useState(query.get('destination') || 'coep');
  const [earliest, setEarliest] = useState(query.get('earliest') || localInput());
  const [seats, setSeats] = useState(1);
  const [scope, setScope] = useState('general');
  const [failure, setFailure] = useState('');
  const [result, setResult] = useState<Results | null>(null);
  const [focus, setFocus] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const cmd = useCommand();
  const memberships = data.communities.filter(group => group.status === 'approved');
  function reset() { setResult(null); setFocus([]); }
  async function search(event: FormEvent) {
    event.preventDefault();
    const next = '/find?' + new URLSearchParams({ origin, destination, earliest });
    if (!data.actor) { navigate('/auth?next=' + encodeURIComponent(next)); return; }
    if (home) { navigate(next); return; }
    setFailure('');
    reset();
    if (origin === destination) { setFailure('Choose a different destination.'); return; }
    setBusy(true);
    try { setResult(await api<Results>('search', { origin, destination, earliest: instant(earliest), seats, scope })); }
    catch (error) { setFailure((error as Error).message); }
    finally { setBusy(false); }
  }
  async function request(match: Match) {
    const response = await cmd.run('ride/request', { id: match.id, origin: match.pickup, destination: match.dropoff, seats, pickupAt: match.pickupAt });
    if (response) navigate('/inbox', { state: { requested: true } });
  }
  return <>
    {home ? <div className="hero-heading">
      <h1>Carpool in Pune</h1><p>Find a seat or share a ride you’re already taking.</p></div>
      : <PageTitle title="Find a ride" description="Choose your pickup, destination, and when you’re ready to leave."/>}
    <div className="journey-grid">
      <div className="search-panel">
        <div className="trip-tabs"><span className="selected"><Search size={17}/> Find a ride</span><Link to="/offer/new"><CarFront size={19}/> Offer a ride</Link></div>
        <form onSubmit={search} className="search-form" onChange={reset}>
          <div className="field-pair">
            <PlaceField label="Pickup" value={origin} change={setOrigin} data={data}/>
            <button className="swap" aria-label="Swap pickup and destination" type="button" onClick={() => { setOrigin(destination); setDestination(origin); reset(); }}><ArrowDownUp size={17}/></button>
            <PlaceField destination label="Destination" value={destination} change={setDestination} data={data}/>
          </div>
          {!home && <div className="two-fields">
            <label>Ready to leave <input type="datetime-local" value={earliest} onChange={event => setEarliest(event.target.value)} required/></label>
            <SeatSelect value={seats} change={setSeats}/>
          </div>}
          {!home && memberships.length > 0 && <label>Search in <select value={scope} onChange={event => setScope(event.target.value)}>
            <option value="general">General Platform</option>{memberships.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>}
          <button className="primary wide" disabled={busy}><Search size={18}/>{busy ? 'Searching…' : 'Search rides'}<ArrowRight size={18} className="end-icon"/></button>
          {home && <div className="quick-picks"><small>Explore stops</small>{['baner', 'hinjawadi', 'station'].map(id => <button key={id} type="button" onClick={() => setDestination(id)}><MapPin size={13}/>{name(data, id)}</button>)}</div>}
          <Failure value={failure || cmd.failure}/>
        </form>
      </div>
      <JourneyMap places={data.places} path={focus.length ? focus : shortestPath(fixtureEdges, origin, destination)?.stops ?? [origin, destination]}
        styleUrl={data.mapStyle} heading="Pune ride map" caption={`${name(data, origin)} to ${name(data, destination)}`}/>
    </div>
    {result && <section className="section-space" aria-live="polite"><h2>Available rides</h2>
      {result.partial && <p className="notice">This search checked the first 40 eligible departures.</p>}
      {!result.matches.length ? <Empty icon={<Search/>} title="No matching rides">Try another departure time or a nearby fixture stop.</Empty>
        : <div className="list-stack">{result.matches.map(match => <article className="ride-row" key={match.id}>
          <span className="avatar large">{match.driver[0]}</span><div><h3>{name(data, match.pickup)} <ArrowRight size={15}/> {name(data, match.dropoff)}</h3>
            <p>{match.driver} · {formatDate(match.pickupAt)} · {match.available} {match.available === 1 ? 'seat' : 'seats'} · ₹0</p></div>
          <div className="row-actions"><button className="secondary" onClick={() => setFocus(match.path)}>Show route</button><button className="primary" disabled={cmd.busy} onClick={() => void request(match)}>Request seat</button></div>
        </article>)}</div>}
    </section>}
    {home && <div className="home-below"><div className="section-heading"><div><h2>Find your community</h2><p>Share everyday journeys with people who go your way.</p></div>
      <Link className="text-link" to="/communities">Explore communities <ArrowUpRight size={16}/></Link></div>
      <div className="community-grid">{data.communities.slice(0, 3).map(group => <CommunityCard key={group.id} group={group}/>)}</div>
    </div>}
  </>;
}

export function OfferRide({ data }: { data: Bootstrap }) {
  const query = new URLSearchParams(useLocation().search);
  const [origin, setOrigin] = useState(query.get('start') || 'wakad');
  const [destination, setDestination] = useState(query.get('end') || 'station');
  const [departure, setDeparture] = useState(localInput(5));
  const [seats, setSeats] = useState(2);
  const [isPublic, setPublic] = useState(true);
  const [communities, setCommunities] = useState<string[]>([]);
  const [repeat, setRepeat] = useState(false);
  const [days, setDays] = useState<number[]>([]);
  const [until, setUntil] = useState(localInput(14 * 24).slice(0, 10));
  const [preview, setPreview] = useState<Path | null>(null);
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(false);
  const cmd = useCommand();
  const navigate = useNavigate();
  const approved = data.communities.filter(group => group.status === 'approved');
  const canPublish = !!data.actor?.verified;
  const occurrences = repeat && departure && until ? scheduledDates(new Date(instant(departure)), until, days) : null;
  if (!data.actor) return <Navigate to="/auth?next=%2Foffer%2Fnew" replace/>;
  async function review(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setFailure('');
    try { setPreview(await api<Path>('routes/preview', { origin, destination })); }
    catch (error) { setFailure((error as Error).message); }
    finally { setLoading(false); }
  }
  async function publish() {
    if (!preview || (repeat && !occurrences?.length)) return;
    const outcome = await cmd.run<{ id: string }>('ride/publish', { origin, destination, departure: instant(departure), seats, public: isPublic, communities,
      ...(repeat ? { repeat: { days, until } } : {}) });
    if (outcome) navigate('/rides/' + outcome.id);
  }
  return <><PageTitle title="Offer a ride" description="Share seats on a journey you’re already taking."/>
    {!canPublish && <p className="notice">Publishing requires the verified fixture driver. <Link to="/auth?next=%2Foffer%2Fnew">Switch profile</Link></p>}
    <div className="journey-grid"><div className="search-panel"><form className="search-form" onSubmit={review} onChange={() => setPreview(null)}>
      <PlaceField label="Start" value={origin} change={setOrigin} data={data}/>
      <PlaceField destination label="Destination" value={destination} change={setDestination} data={data}/>
      <div className="two-fields"><label>Departure <input type="datetime-local" value={departure} onChange={event => setDeparture(event.target.value)} required/></label>
        <SeatSelect value={seats} change={setSeats}/></div>
      {approved.length ? <fieldset><legend>Who can see this ride?</legend>
        <label className="check"><input type="checkbox" checked={isPublic} onChange={event => setPublic(event.target.checked)}/> General Platform</label>
        {approved.map(group => <label className="check" key={group.id}><input type="checkbox" checked={communities.includes(group.id)}
          onChange={event => setCommunities(value => event.target.checked ? [...value, group.id] : value.filter(id => id !== group.id))}/> {group.name}</label>)}</fieldset>
        : <p className="inline-info"><Globe2 size={17}/> General Platform</p>}
      <fieldset><legend>Schedule</legend>
        <label className="check"><input type="checkbox" checked={repeat} onChange={event => {
          setRepeat(event.target.checked);
          if (event.target.checked && !days.length && departure) setDays([new Date(departure.slice(0, 10) + 'T00:00:00Z').getUTCDay()]);
        }}/> Repeat weekly</label>
        {repeat && <>
          <div className="weekday-list">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day, index) =>
            <label className="check" key={day}><input type="checkbox" checked={days.includes(index)} onChange={event =>
              setDays(value => event.target.checked ? [...value, index] : value.filter(item => item !== index))}/> {day}</label>)}</div>
          <label>Last day<input type="date" required value={until} min={departure.slice(0, 10)} max={localInput(29 * 24).slice(0, 10)}
            onChange={event => setUntil(event.target.value)}/></label>
          <p className="booking-note">{occurrences?.length ? `${occurrences.length} departures at the chosen local time.` :
            'Select the first departure’s weekday and an end date within 30 days.'}</p>
        </>}
      </fieldset>
      <button className="secondary wide" disabled={loading || (!isPublic && !communities.length)}><Route size={17}/>{loading ? 'Calculating…' : 'Preview journey'}</button>
      {preview && <div className="review"><h3>{preview.stops.map(stop => name(data, stop)).join(' → ')}</h3>
        <p>{(preview.metres / 1000).toFixed(1)} km · {Math.ceil((preview.seconds + preview.edges.length * 75) / 60)} min estimated · {seats} {seats === 1 ? 'seat' : 'seats'} · ₹0</p>
        <button className="primary wide" type="button" onClick={() => void publish()} disabled={!canPublish || cmd.busy || (repeat && !occurrences?.length)}>
          {repeat ? 'Publish recurring rides' : 'Publish ride'} <ArrowRight size={17}/></button></div>}
      <Failure value={failure || cmd.failure}/>
    </form></div><JourneyMap places={data.places} path={preview?.stops ?? [origin, destination]} styleUrl={data.mapStyle} heading="Journey preview" caption="Development fixture route"/></div>
  </>;
}
