import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ManagedTrip, ManagedVehicle, MeetingPlace, ManagedLocation } from '../../../packages/contracts/managed.ts';
import { api, type Bootstrap } from './api.ts';
import { JourneyMap } from './map.tsx';
import { Failure, formatDate, instant, localInput, PageTitle, useCommand } from './ui.tsx';

function SignIn() {
  const page = useLocation();
  return <Navigate to={'/auth?next=' + encodeURIComponent(page.pathname)} replace/>;
}
function PointInput({ label, list, value, change }: {
  label: string; list: MeetingPlace[]; value: string; change: (id: string) => void;
}) {
  const [filter,setFilter] = useState('');
  const matches = list.filter(item => item.label.toLowerCase().includes(filter.trim().toLowerCase()));
  return <div className="list-stack"><label>{label} search<input value={filter} onChange={event => setFilter(event.target.value)}
    placeholder="Type an approved meeting point or area"/></label>
    <label>{label}<select required value={value} onChange={event => change(event.target.value)}>
      <option value="">Choose a meeting point</option>
      {matches.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
      {value && !matches.some(item => item.id === value) && <option value={value}>{list.find(item => item.id === value)?.label}</option>}
    </select></label>
  </div>;
}

export function ManagedRideForm({ data, offer = false }: { data: Bootstrap; offer?: boolean }) {
  const navigate = useNavigate();
  const admitted = !!data.managed?.open;
  const points = useQuery({ queryKey: ['managed-meeting-points'], enabled: admitted && !!data.actor,
    queryFn: () => api<MeetingPlace[]>('managed/points') });
  const command = useCommand();
  const [pickup,setPickup] = useState('');
  const [dropoff,setDropoff] = useState('');
  const [departure,setDeparture] = useState(localInput(offer ? 2 : 0));
  const [seats,setSeats] = useState(1);
  const [community,setCommunity] = useState('');
  const [results,setResults] = useState<ManagedTrip[] | null>(null);
  const [error,setError] = useState('');
  const [searching,setSearching] = useState(false);
  const vehicle = useQuery({ queryKey: ['managed-vehicle',data.actor?.id], enabled: admitted && offer && !!data.actor,
    queryFn: () => api<ManagedVehicle | null>('managed/vehicle') });
  if (!admitted) return <>
    <PageTitle title="Bookings are currently closed" description="You can still look up locations and plan a journey in Pune."/>
    <section className="panel list-stack" aria-label="Ride options">
      <div className="row-actions">
        <Link className="primary" to={offer ? '/journey/offer' : '/journey'}>Open journey planner</Link>
        {offer && <Link className="secondary" to="/driver">Driver and vehicle verification</Link>}
        {data.actor && <Link className="secondary" to="/my-rides">My rides</Link>}
        {data.managed?.canOperate && <Link className="secondary" to="/admin/trips">Ride operations</Link>}
      </div>
    </section>
  </>;
  if (!data.actor) return <SignIn/>;
  const validVehicle = vehicle.data?.state === 'approved' && !!vehicle.data.valid_until && Date.parse(vehicle.data.valid_until)>Date.now();
  const pins = [pickup,dropoff].flatMap(id => {
    const result = points.data?.find(item => item.id === id);
    return result ? [result.point] : [];
  });
  return <><PageTitle title={offer ? 'Offer a ride' : 'Find a ride'} description="Choose approved pickup and drop-off points in Pune."/>
    <div className="journey-grid"><form className="panel form-panel" onSubmit={async event => {
      event.preventDefault(); setError(''); setResults(null);
      if (!pickup || pickup === dropoff) return;
      if (offer) {
        const published = await command.run<{ id: string }>('managed/publish', { pickup,dropoff,departure:instant(departure),seats,community:community || null });
        if (published) navigate('/trip/' + published.id);
      } else {
        setSearching(true);
        try { setResults(await api<ManagedTrip[]>('managed/search',{ pickup,dropoff,start:instant(departure),seats })); }
        catch (failure) { setError((failure as Error).message); }
        finally { setSearching(false); }
      }
    }}>
      {offer && !validVehicle && <Link className="secondary" to="/driver">Driver and vehicle verification</Link>}
      <Failure value={points.error?.message || vehicle.error?.message}/>
      <PointInput label="Pickup" list={points.data || []} value={pickup} change={value => { setPickup(value); setResults(null); }}/>
      <PointInput label="Drop-off" list={points.data || []} value={dropoff} change={value => { setDropoff(value); setResults(null); }}/>
      <label>{offer ? 'Departure' : 'Ready after'}<input type="datetime-local" required value={departure}
        onChange={event => { setDeparture(event.target.value); setResults(null); }}/></label>
      <label>Seats<select value={seats} onChange={event => { setSeats(Number(event.target.value)); setResults(null); }}>
        {Array.from({ length: offer ? vehicle.data?.seat_limit || 1 : 6 },(_,i) => <option key={i}>{i+1}</option>)}</select></label>
      {offer && <label>Who can see this ride?<select value={community} onChange={event => setCommunity(event.target.value)}>
        <option value="">General platform</option>
        {data.communities.filter(group => group.status === 'approved').map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></label>}
      <button className="primary" disabled={!pickup || !dropoff || pickup === dropoff || searching || command.busy || (offer && !validVehicle)}>
        {searching || command.busy ? 'Checking…' : offer ? 'Publish free ride' : 'Search rides'}
      </button>
      <Link className="text-link" to="/journey">Look up an address or preview a road route</Link>
      {offer && <Link className="text-link" to="/journey/offer">Save a private journey draft</Link>}
      <Failure value={error || command.failure}/>
    </form><JourneyMap realLines={[]} pins={pins} styleUrl={data.mapStyle} caption="Approved meeting points"/></div>
    {!!results && <section className="section-space list-stack" aria-live="polite"><h2>Available rides</h2>
      {results.length === 0 && <p>No trips match the chosen points and departure window.</p>}
      {results.map(trip => <article className="ride-row" key={trip.id}><div><h3>{trip.pickup} → {trip.dropoff}</h3>
        <p>{trip.driver} · {formatDate(trip.departure)} · {trip.available} seats available · Free</p></div>
        <Link className="secondary" to={'/trip/' + trip.id}>See ride</Link></article>)}
    </section>}
  </>;
}

export function ManagedRideList({ data }: { data: Bootstrap }) {
  const trips = useQuery({ queryKey: ['managed-mine',data.actor?.id], enabled: !!data.actor,
    queryFn: () => api<ManagedTrip[]>('managed/my-trips'), refetchInterval: 15000 });
  if (!data.actor) return <SignIn/>;
  return <><PageTitle title="My rides" description="Manage trips and seat requests." action={<Link className="primary" to="/offer/new">Offer a ride</Link>}/>
    <Failure value={trips.error?.message}/>
    {trips.isPending && <p role="status">Loading rides…</p>}
    {trips.data?.length === 0 && <p>Your published rides and seat requests will appear here.</p>}
    <div className="list-stack">{trips.data?.map(trip => <Link className="ride-row" key={trip.id} to={'/trip/' + trip.id}>
      <div><h3>{trip.pickup} → {trip.dropoff}</h3><p>{formatDate(trip.departure)} · {trip.is_driver ? 'Driving' : trip.booking_state} · {trip.state}</p></div>
    </Link>)}</div>
  </>;
}

function LiveTracking({ trip, participant, styleUrl }: { trip: ManagedTrip; participant: boolean; styleUrl: string }) {
  const client = useQueryClient();
  const [sharingId,setSharingId] = useState('');
  const [error,setError] = useState('');
  const [clock,setClock] = useState(Date.now);
  const command = useCommand();
  const active = trip.state === 'active';
  const position = useQuery({ queryKey: ['managed-location',trip.id], enabled: active && participant,
    queryFn: () => api<{ position: ManagedLocation | null }>('managed/trips/' + trip.id + '/location'),
    refetchInterval: 5000, gcTime: 0, retry: false });
  useEffect(() => {
    if (!active || !participant) return;
    const timer = window.setInterval(() => setClock(Date.now()),5000);
    return () => window.clearInterval(timer);
  },[active,participant]);
  useEffect(() => {
    if (!active || !trip.is_driver || !sharingId) return;
    let sending = false;
    let last = 0;
    let closed = false;
    const controller = new AbortController();
    const watch = navigator.geolocation.watchPosition(item => {
      if (closed || sending || Date.now()-last < 5000) return;
      if (item.coords.accuracy>150) { setError('Location accuracy is low. Keep this page open and try again outdoors.'); return; }
      last = Date.now();
      sending = true;
      void api('managed/trips/' + trip.id + '/location', { sharingId, point:[item.coords.longitude,item.coords.latitude],
        accuracy:item.coords.accuracy,capturedAt:new Date(item.timestamp).toISOString() }, undefined, controller.signal)
        .then(() => { if (!closed) setError(''); }).catch(failure => { if (!closed) setError(failure.message); })
        .finally(() => { sending = false; });
    }, () => { if (!closed) setError('Location permission or a current GPS fix is unavailable.'); },
    { enableHighAccuracy:true, maximumAge:0, timeout:15000 });
    return () => { closed=true; controller.abort(); navigator.geolocation.clearWatch(watch); };
  }, [active,trip.id,trip.is_driver,sharingId]);
  if (!participant || !active) return trip.lines && <JourneyMap realLines={trip.lines} styleUrl={styleUrl} caption="Planned route"/>;
  const update = position.data?.position;
  const current = update && !position.error && clock-Date.parse(update.capturedAt)<45000 ? update : null;
  return <section className="list-stack"><h2>Live ride</h2>
    {trip.is_driver && (sharingId ? <button className="secondary" disabled={command.busy} onClick={async () => {
      setSharingId(''); await command.run('managed/stop-sharing',{ id:trip.id });
      await client.invalidateQueries({ queryKey:['managed-location',trip.id] });
    }}>Stop location sharing</button> : <button className="primary" disabled={command.busy} onClick={async () => {
      if (!navigator.geolocation) { setError('This browser cannot share location.'); return; }
      const started = await command.run<{ sharingId: string }>('managed/share-start',{ id:trip.id });
      if (started) setSharingId(started.sharingId);
    }}>Share my location</button>)}
    {trip.is_driver && <p>Keep this page open while sharing. Only confirmed passengers can see the latest update.</p>}
    <Failure value={error || command.failure || position.error?.message}/>
    <p role="status">{current ? 'Updated ' + formatDate(current.capturedAt) + ' · accuracy ' + Math.round(current.accuracy) + ' m' : 'No recent location update.'}</p>
    <JourneyMap realLines={trip.lines || []} pins={current ? [current.point] : []} styleUrl={styleUrl} caption={current ? 'Latest driver location' : 'Planned route'}/>
  </section>;
}

function PickupCode({ bookingId }: { bookingId: string }) {
  const pin = useQuery({ queryKey:['managed-pickup-code',bookingId], gcTime:0, refetchInterval:15000, retry:false,
    queryFn: () => api<{ code:string }>('managed/bookings/' + bookingId + '/pickup-code') });
  return <div className="notice"><h3>Pickup code</h3>
    {pin.isPending && <p role="status">Getting code…</p>}
    <Failure value={pin.error?.message}/>
    {pin.data && !pin.error && <p><strong>{pin.data.code}</strong> · Share only with your driver at the vehicle.</p>}
  </div>;
}

function VerifyPickup({ bookingId, tripId }: { bookingId: string; tripId: string }) {
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const client = useQueryClient();
  return <form className="form-panel" onSubmit={async event => {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code');
    setBusy(true); setError('');
    try {
      await api('managed/bookings/' + bookingId + '/pickup',{ code });
      await client.invalidateQueries({ queryKey:['managed-trip',tripId] });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }}>
    <label>Passenger pickup code<input name="code" required pattern="[0-9]{6}" inputMode="numeric" autoComplete="off" maxLength={6}/></label>
    <button className="secondary" disabled={busy}>Verify pickup</button><Failure value={error}/>
  </form>;
}

export function ManagedRideDetail({ data }: { data: Bootstrap }) {
  const { id } = useParams();
  const [seats,setSeats] = useState(1);
  const command = useCommand();
  const ride = useQuery({ queryKey: ['managed-trip',id,data.actor?.id], enabled: !!data.actor,
    queryFn: () => api<ManagedTrip>('managed/trips/' + id), refetchInterval: 10000 });
  if (!data.actor) return <SignIn/>;
  const trip = ride.data;
  if (!trip) return <><Failure value={ride.error?.message}/>{ride.isPending && <p role="status">Loading ride…</p>}</>;
  const ownBooking = !trip.is_driver ? trip.bookings?.[0] : undefined;
  const scheduled = trip.state === 'published' && Date.parse(trip.departure)>Date.now();
  return <><PageTitle title={trip.pickup + ' → ' + trip.dropoff} description={formatDate(trip.departure) + ' · ' + trip.state}/>
    <div className="journey-grid"><section className="panel form-panel"><h2>Ride details</h2>
      <p>Driver {trip.driver} · Free</p>{trip.vehicle && <p>{trip.vehicle} · {trip.plate}</p>}
      <Failure value={command.failure}/>
      {trip.is_driver ? <>
        {trip.state === 'published' && <>
          <button className="primary" disabled={command.busy || Date.now()<Date.parse(trip.departure)-900000}
            onClick={() => void command.run('managed/start',{ id })}>Start ride</button>
          <button className="secondary" disabled={command.busy} onClick={() => {
            if (window.confirm('Cancel this ride and its seat requests?')) void command.run('managed/cancel-trip',{ id });
          }}>Cancel ride</button>
        </>}
        {trip.state === 'active' && <button className="primary" disabled={command.busy} onClick={() => {
          if (window.confirm('Finish this ride and stop location sharing?')) void command.run('managed/finish',{ id });
        }}>Finish ride</button>}
        <h3>Seat requests</h3>
        {trip.bookings?.map(booking => <div className="membership-row" key={booking.id}><span>{booking.name} · {booking.seats} · {booking.state}</span>
          {booking.state === 'pending' && scheduled && <div className="row-actions">
            <button className="primary" disabled={command.busy} onClick={() => void command.run('managed/accept',{ id:booking.id })}>Accept</button>
            <button className="secondary" disabled={command.busy} onClick={() => void command.run('managed/decline',{ id:booking.id })}>Decline</button>
          </div>}
          {trip.state === 'active' && booking.state === 'confirmed' &&
            (booking.picked_up_at ? <span>Pickup verified</span> : <VerifyPickup bookingId={booking.id} tripId={trip.id}/>)}
        </div>)}
      </> : <>
        {ownBooking && <p role="status">Booking {ownBooking.state}</p>}
        {trip.state === 'active' && ownBooking?.state === 'confirmed' &&
          (ownBooking.picked_up_at ? <p>Pickup verified</p> : <PickupCode bookingId={ownBooking.id}/>)}
        {scheduled && (!ownBooking || ownBooking.state === 'cancelled') && data.managed?.open && <>
          <label>Seats<select value={seats} onChange={event => setSeats(Number(event.target.value))}>
            {Array.from({ length:trip.seats },(_,i) => <option key={i}>{i+1}</option>)}</select></label>
          <button className="primary" disabled={command.busy} onClick={() => void command.run('managed/request',{ id,seats })}>Request seats</button>
        </>}
        {scheduled && ownBooking && ['pending','confirmed'].includes(ownBooking.state) &&
          <button className="secondary" disabled={command.busy} onClick={() => {
            if (window.confirm('Cancel your seat request?')) void command.run('managed/cancel-booking',{ id:ownBooking.id });
          }}>Cancel seat request</button>}
      </>}
      <Link className="text-link" to={ownBooking ? '/safety?managedBooking=' + ownBooking.id : '/safety'}>Safety centre</Link>
    </section>
    <LiveTracking key={trip.id} trip={trip} participant={!!trip.is_driver || ownBooking?.state === 'confirmed'} styleUrl={data.mapStyle}/>
    </div>
  </>;
}
