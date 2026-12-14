import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, CalendarDays, CarFront, Clock3, Inbox } from 'lucide-react';
import type { Booking, Ride } from '../../../packages/contracts/index.ts';
import { api, type Bootstrap, type MyRides } from './api.ts';
import { JourneyMap } from './map.tsx';
import { Empty, Failure, formatDate, name, PageTitle, useCommand } from './ui.tsx';

const notificationText: Record<string, string> = {
  PassengerRequestOpened: 'A passenger requested a seat',
  BookingConfirmed: 'A booking was confirmed',
  BookingCancelled: 'A booking was cancelled',
  RideCancelled: 'A ride was cancelled',
  CommunityMembershipApproved: 'Your community membership was approved',
  CommunityMembershipRejected: 'Your community request was declined',
  ManagedSeatRequested: 'A passenger requested seats',
  ManagedBookingConfirmed: 'Your seat request was confirmed',
  ManagedBookingDeclined: 'Your seat request was declined',
  ManagedBookingCancelled: 'A passenger cancelled a seat request',
  ManagedTripCancelled: 'Your ride was cancelled',
};
function Updates({ actor }: { actor: string }) {
  const client = useQueryClient();
  const [failure, setFailure] = useState('');
  const items = useQuery({ queryKey: ['notifications', actor], refetchInterval: 15000,
    queryFn: () => api<{ event_id: string; kind: string; target_id: string; created_at: string; read_at: string | null }[]>('me/notifications') });
  if (!items.data?.length && !items.error) return null;
  return <section className="list-stack section-space"><h2>Updates</h2><Failure value={failure || items.error?.message}/>
    {items.data?.map(item => <article key={item.event_id} className="ride-row notification-row">
      <div><h3>{notificationText[item.kind] || 'Ride update'}</h3><p>{formatDate(item.created_at)}{item.read_at ? '' : ' · Unread'}</p></div>
      {item.kind.startsWith('Booking') && <Link className="text-link" to={'/bookings/' + item.target_id}>Open booking</Link>}
      {item.kind.startsWith('Managed') && <Link className="text-link" to={'/trip/' + item.target_id}>Open ride</Link>}
      {!item.read_at && <button className="secondary" onClick={async () => {
        setFailure('');
        try { await api('notifications/' + item.event_id + '/read', {}); await client.invalidateQueries({ queryKey: ['notifications', actor] }); }
        catch (error) { setFailure((error as Error).message); }
      }}>Mark read</button>}
    </article>)}
  </section>;
}

export function Activity({ data, inbox = false }: { data: Bootstrap; inbox?: boolean }) {
  const rides = useQuery({ queryKey: ['my-rides', data.actor?.id], enabled: !!data.actor, queryFn: () => api<MyRides>('me/rides') });
  const cmd = useCommand();
  const location = useLocation();
  if (!data.actor) return <Navigate to={`/auth?next=${encodeURIComponent(inbox ? '/inbox' : '/my-rides')}`} replace/>;
  return <><PageTitle title={inbox ? 'Inbox' : 'My rides'} description={inbox ? 'Manage requests and see their latest status.' : 'Your offered journeys and confirmed bookings.'}
    action={!inbox && <Link className="primary" to={data.bookingsOpen ? '/demo/offer' : '/offer/new'}><CarFront size={18}/>{data.bookingsOpen ? 'Offer a demo ride' : 'Offer a ride'}</Link>}/>
    {location.state?.requested && <p className="notice success" role="status">Request sent. Your seat is confirmed once the driver accepts.</p>}
    {rides.isPending && <p role="status">Loading your rides…</p>}<Failure value={rides.error?.message || cmd.failure}/>
    {inbox ? rides.data && (rides.data.offers.length ? <div className="list-stack">{rides.data.offers.map(offer => <article className="ride-row" key={offer.id}>
      <span className="tile-icon"><Inbox size={20}/></span><div><h3>{name(data, offer.origin)} <ArrowRight size={15}/> {name(data, offer.destination)}</h3>
        <p>{offer.actor_id === data.actor?.id ? offer.driver + ' driving' : offer.passenger + ' riding'} · {formatDate(offer.pickup_at)} · ₹0</p>
        <span className="state">{offer.status === 'proposed' ? 'Awaiting driver' : offer.status}</span></div>
      {offer.status === 'proposed' && <div className="row-actions">
        {offer.actor_id !== data.actor?.id && <button className="primary" disabled={cmd.busy} onClick={() => void cmd.run('offer/accept', { id: offer.id })}>Accept request</button>}
        <button className="secondary" disabled={cmd.busy} onClick={() => void cmd.run('offer/decline', { id: offer.id })}>{offer.actor_id === data.actor?.id ? 'Withdraw' : 'Decline'}</button></div>}
    </article>)}</div> : <Empty title="No ride requests yet" icon={<Inbox/>}>Requests and driver responses will appear here.</Empty>) : rides.data && <>
      <section><h2>Bookings</h2>{rides.data.bookings.length ? <div className="list-stack">{rides.data.bookings.map(booking => <article className="ride-row" key={booking.id}>
        <span className="tile-icon"><CalendarDays size={21}/></span><div><h3>{name(data, booking.origin)} <ArrowRight size={15}/> {name(data, booking.destination)}</h3>
          <p>{formatDate(booking.pickup_at)} · {booking.driver} driving · ₹0</p><span className="state">{booking.status}</span>
          <Link className="text-link booking-link" to={'/bookings/' + booking.id}>Booking details <ArrowUpRight size={14}/></Link></div>
        {booking.status === 'confirmed' && new Date(booking.pickup_at).getTime() > Date.now() && <button className="secondary" disabled={cmd.busy}
          onClick={() => { if (window.confirm('Cancel this booking?')) void cmd.run('booking/cancel', { id: booking.id }); }}>Cancel booking</button>}
      </article>)}</div> : <Empty title="No bookings yet" icon={<CalendarDays/>}>Find a ride to request a seat.</Empty>}</section>
      <section className="section-space"><h2>Offered journeys</h2>{rides.data.rides.length ? <div className="list-stack">{rides.data.rides.map(ride => <Link className="ride-row" key={ride.id} to={'/rides/' + ride.id}>
        <span className="tile-icon"><CarFront size={21}/></span><div><h3>{name(data, ride.origin)} <ArrowRight size={15}/> {name(data, ride.destination)}</h3>
          <p>{formatDate(ride.departure)} · {ride.status}{ride.seriesId ? ' · Recurring' : ''}</p></div><ArrowUpRight size={19}/>
      </Link>)}</div> : <Empty title="No journeys offered" icon={<CarFront/>}>Published journeys will appear here.</Empty>}</section>
    </>}
    {inbox && <Updates actor={data.actor.id}/>}
  </>;
}

export function BookingDetail({ data }: { data: Bootstrap }) {
  const { id } = useParams();
  const booking = useQuery({ queryKey: ['booking', data.actor?.id, id], enabled: !!data.actor,
    queryFn: () => api<Booking & { seats: number }>('bookings/' + id) });
  const cmd = useCommand();
  if (!data.actor) return <Navigate to={'/auth?next=' + encodeURIComponent('/bookings/' + id)} replace/>;
  if (!booking.data) return <><Failure value={booking.error?.message}/>{booking.isPending && <p role="status">Loading booking…</p>}</>;
  const item = booking.data;
  return <><Link className="text-link" to="/my-rides"><ArrowLeft size={17}/> My rides</Link>
    <PageTitle title={name(data, item.origin) + ' to ' + name(data, item.destination)} description="Shared journey booking"/>
    <section className="panel form-panel"><span className="state">{item.status}</span>
      <h2>Journey details</h2><div className="list-stack">
        <p><strong>Pickup</strong> · {name(data, item.origin)} · {formatDate(item.pickup_at)}</p>
        <p><strong>Drop-off</strong> · {name(data, item.destination)} · {formatDate(item.dropoff_at)}</p>
        <p><strong>Driver</strong> · {item.driver}</p><p><strong>Passenger</strong> · {item.passenger}</p>
        <p><strong>Reserved seats</strong> · {item.seats}</p><p><strong>Contribution</strong> · ₹0</p>
      </div>
      {item.status === 'confirmed' && new Date(item.pickup_at).getTime() > Date.now() && <button className="secondary" disabled={cmd.busy}
        onClick={() => { if (window.confirm('Cancel this booking?')) void cmd.run('booking/cancel', { id: item.id }); }}>Cancel booking</button>}
      {data.support.open && <Link className="text-link" to={'/safety?booking=' + item.id}>Report a concern</Link>}
      <Failure value={cmd.failure}/>
    </section>
  </>;
}
export function RideDetail({ data }: { data: Bootstrap }) {
  const { id } = useParams();
  const query = useQuery({ queryKey: ['ride', data.actor?.id, id], enabled: !!data.actor, queryFn: () => api<Ride>('rides/' + id) });
  const cmd = useCommand();
  if (!data.actor) return <Navigate to={'/auth?next=' + encodeURIComponent('/rides/' + id)} replace/>;
  if (!query.data) return <><Failure value={query.error?.message}/>{query.isPending && <p role="status">Loading ride…</p>}</>;
  const ride = query.data;
  return <><Link className="text-link" to="/my-rides"><ArrowLeft size={17}/> My rides</Link>
    <PageTitle title={name(data, ride.origin) + ' to ' + name(data, ride.destination)} description={ride.driver + ' · ' + formatDate(ride.departure)}/>
    <div className="journey-grid"><div className="panel list-stack"><h2>Journey itinerary</h2><span className="state">{ride.status}</span>
      {ride.seriesId && <p>This departure belongs to a recurring schedule.</p>}
      <ol className="itinerary">{ride.path.map((stop, index) => <li key={index}>{name(data, stop)}</li>)}</ol>
      <p><Clock3 size={16}/> Estimated arrival {formatDate(ride.arrival)}</p>
      {ride.driverId === data.actor.id && ride.status === 'published' && new Date(ride.departure).getTime() > Date.now() && <button className="secondary" disabled={cmd.busy}
        onClick={() => { if (window.confirm('Cancel this departure and its bookings?')) void cmd.run('ride/cancel', { id: ride.id }); }}>
        {ride.seriesId ? 'Cancel this departure' : 'Cancel ride'}</button>}
      {ride.driverId === data.actor.id && data.bookingsOpen && <Link className="text-link" to={'/demo/offer?' + new URLSearchParams({ start: ride.destination, end: ride.origin })}>Plan a return ride</Link>}
      <Failure value={cmd.failure}/></div><JourneyMap places={data.places} path={ride.path} styleUrl={data.mapStyle} caption="Illustrative demo route"/></div>
  </>;
}
