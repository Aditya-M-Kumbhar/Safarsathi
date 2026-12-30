import { useEffect,useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Car as CarFront, CaretRight as ChevronRight, CheckCircle as CircleCheck, PlayCircle as CirclePlay, XCircle as CircleX, Clock as Clock3, CalendarCheck as CalendarClock, UserMinus as UserRoundX, NavigationArrow as Navigation, MapPin } from '@phosphor-icons/react';
import type { ManagedTrip, ManagedBooking, ManagedVehicle, ManagedLocation, MeetingPlan, RideMatch, RidePins, RideAlert, TrafficSnapshot } from '../../../packages/contracts/managed.ts';
import type { Point, RoadPlace } from '../../../packages/contracts/road.ts';
import { isWorldPoint } from '../../../packages/contracts/point.ts';
import { isCountryCode, withinCountryExtent } from '../../../packages/geo/countries.ts';
import { pathLength,projectSegments,routeSegments } from '../../../packages/geo/geometry.ts';
import { googleMapsDirections } from '../../../packages/geo/navigation.ts';
import { committedRange } from '../../../packages/matching/itinerary.ts';
import { trafficTravelSeconds } from '../../../packages/matching/traffic.ts';
import { api, ApiError, type Bootstrap } from './api.ts';
import { JourneyMap,type JourneyMarker } from './map.tsx';
import { DriverJourney } from './driver-journey.tsx';
import { Address, useRoadRoute, type Field } from './road.tsx';
import { browserDate, browserInput, browserInstant, browserZone, Failure, PageTitle, useCommand } from './ui.tsx';
import { PlannerSheet, revealJourneyMap } from './planner-sheet.tsx';
import { CircleNotch, MagnifyingGlass } from '@phosphor-icons/react';
import { CountrySelect, initialCountry } from './country.tsx';
import { FareFields,FareNegotiation, defaultCurrency, moneyInput, seatPrice, type FareDraft } from './fares.tsx';
import { contributionForSegment, currencyDigits, formatContribution, maxMinor, toMinor } from '../../../packages/pricing/contributions.ts';
import { BrowserAlertControl } from './ride-notifications.tsx';
import { BrandLoading } from './loading.tsx';
import { IdentityBadges, MembershipPrompt, type MembershipReturn } from './billing.tsx';
import { RatingBadge, RatingControl } from './ride-chat.tsx';

function SignIn() {
  const page = useLocation();
  return <Navigate to={'/auth?next=' + encodeURIComponent(page.pathname+page.search)} replace/>;
}
const endpointLabels = { pickup: 'Pickup', dropoff: 'Drop-off' };
type RideEndpoint = keyof typeof endpointLabels;
type DayResults = { rides:ManagedTrip[]; more:boolean; partial:boolean; nextRides?:ManagedTrip[]; alternativeRides?:ManagedTrip[];alert?:RideAlert|null };
type OfferDraft={fields:Record<RideEndpoint,Field>;country:string;fare:FareDraft;departure:string;seats:number;community:string};
type FinderDraft={fields:Record<RideEndpoint,Field>;country:string;seats:number;travelDate:string;travelZone:string};
type RideSelection={match?:RideMatch;pins?:RidePins;requestedPins?:RidePins;seats?:number;journeyDate?:string;finderDraft?:FinderDraft};
function rideSelection(trip:ManagedTrip,pins:RidePins|undefined,draft:FinderDraft):RideSelection{
  return {match:trip.match,pins:trip.match?.coveragePercent?{pickup:trip.match.pickup,dropoff:trip.match.dropoff}:pins,
    requestedPins:pins,seats:draft.seats,journeyDate:draft.travelDate,finderDraft:draft};
}
const accessDistance = (metres: number) => metres < 1000 ? `${metres} m` : `${(metres/1000).toFixed(1)} km`;
const routePercentage=(ride:ManagedTrip)=>ride.match?.matchPercent??ride.match?.coveragePercent;
function rankByRoute(a:ManagedTrip,b:ManagedTrip){return (routePercentage(b)??-1)-(routePercentage(a)??-1)||
  (a.match?(a.match.pickupDistance+a.match.dropoffDistance):0)-(b.match?(b.match.pickupDistance+b.match.dropoffDistance):0);}
const alertCacheKey=(account:string)=>'safar-ride-alert-retry:'+account;
function cachedRideAlerts(account:string):RideAlert[]{
  try{const saved:unknown=JSON.parse(localStorage.getItem(alertCacheKey(account))||'[]');
    if(!Array.isArray(saved))return [];
    return saved.filter((item):item is RideAlert=>!!item&&typeof item.id==='string'&&typeof item.date==='string'&&typeof item.timeZone==='string'&&
      typeof item.pickupLabel==='string'&&typeof item.dropoffLabel==='string'&&Number.isInteger(item.seats)&&item.seats>=1&&item.seats<=6&&
      (item.country===null||isCountryCode(item.country))&&isWorldPoint(item.pins?.pickup)&&isWorldPoint(item.pins?.dropoff)&&
      Date.parse(item.expiresAt)+7*86400000>Date.now()).slice(-5);
  }catch{return [];}
}
function cacheRideAlert(account:string,alert:RideAlert){
  try{localStorage.setItem(alertCacheKey(account),JSON.stringify([...cachedRideAlerts(account).filter(item=>item.id!==alert.id),alert].slice(-5)));}catch{/* Storage is optional. */}
}
function forgetRideAlert(account:string,id:string){
  try{localStorage.setItem(alertCacheKey(account),JSON.stringify(cachedRideAlerts(account).filter(item=>item.id!==id)));}catch{/* Storage is optional. */}
}
function dayOffset(ride:ManagedTrip,date:string) {
  const pickupDate=browserInput(new Date(ride.match?.estimatedPickup ?? ride.departure)).slice(0,10);
  return Math.round((Date.parse(pickupDate)-Date.parse(date))/86400000);
}
function dateDistanceLabel(days:number) {
  const distance=Math.abs(days);
  return `${distance} ${distance===1?'day':'days'} ${days<0?'before':'after'}`;
}

export function RideContact({ account }: { account:string }) {
  const client = useQueryClient();
  const contact = useQuery({ queryKey:['ride-contact',account], queryFn:() => api<{ phone:string|null }>('managed/contact') });
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  async function save(phone: string | null) {
    setBusy(true); setError(''); setMessage('');
    try {
      const value = await api<{phone:string|null}>('managed/contact',{ phone });
      client.setQueryData(['ride-contact',account],value);
      await client.invalidateQueries({ queryKey:['managed-trip'] });
      setMessage(phone ? 'Ride phone number saved.' : 'Ride phone number removed.');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="panel form-panel section-space"><h2>Ride phone number</h2>
    <p>When you save a number, it’s shared with the other person on a confirmed, upcoming or active ride. You can remove it here at any time.</p>
    <Failure value={error || contact.error?.message}/>
    {contact.data && <form className="form-panel" key={contact.data.phone || 'empty'} onSubmit={event => {
      event.preventDefault();
      const phone = String(new FormData(event.currentTarget).get('phone')).trim().replace(/[\s()-]/g,'');
      void save(phone);
    }}>
      <label>Phone number with country code<input name="phone" type="tel" autoComplete="tel" required maxLength={25}
        placeholder="+country code and number" defaultValue={contact.data.phone || ''}/></label>
      <div className="row-actions"><button className="primary" disabled={busy}>Save and share for confirmed rides</button>
        {contact.data.phone && <button className="secondary" type="button" disabled={busy} onClick={() => void save(null)}>Remove number</button>}</div>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function SavedRideAlerts({account}:{account:string}) {
  const alerts=useQuery({queryKey:['ride-alerts',account],queryFn:()=>api<RideAlert[]>('managed/ride-alerts')});
  const [busy,setBusy]=useState<string|null>(null),[error,setError]=useState('');
  async function stop(id:string){setBusy(id);setError('');try{await api('managed/ride-alerts/'+id+'/cancel',{});forgetRideAlert(account,id);await alerts.refetch();}catch(failure){setError((failure as Error).message);}finally{setBusy(null);}}
  return <section className="panel form-panel section-space saved-ride-alerts"><h2>Ride alerts</h2><p>Saved searches notify you when a matching ride becomes available.</p>
    <Failure value={error||alerts.error?.message}/>{alerts.isPending&&<p role="status">Loading ride alerts…</p>}
    {alerts.data?.length===0&&<p>No active ride alerts.</p>}
    {alerts.data?.map(alert=><article className="saved-alert-row" key={alert.id}><h3>{alert.pickupLabel} → {alert.dropoffLabel}</h3><p>{alert.date} · {alert.seats} {alert.seats===1?'seat':'seats'}</p><p>Active until {browserDate(alert.expiresAt)}</p>
      <div className="row-actions"><Link className="secondary" to={'/find?alert='+alert.id}>View matching rides</Link><button className="secondary" disabled={busy!==null} onClick={()=>void stop(alert.id)}>Stop alert</button></div></article>)}
    <Link className="text-link" to="/find">Search for a ride</Link>
  </section>;
}

export function ManagedRideForm({ data, offer = false }: { data: Bootstrap; offer?: boolean }) {
  const navigate = useNavigate();
  const location=useLocation();
  const draft=offer?(location.state as {offerDraft?:OfferDraft}|null)?.offerDraft:undefined;
  const finderDraft=!offer?(location.state as {finderDraft?:FinderDraft}|null)?.finderDraft:undefined;
  const notice = new URLSearchParams(location.search).get('notice');
  const requestedAlert=new URLSearchParams(location.search).get('alert');
  const renewAlert=new URLSearchParams(location.search).get('renew');
  const client=useQueryClient();
  const admitted = !!data.managed?.open;
  const [fields,setFields] = useState<Record<RideEndpoint, Field>>(()=>draft?.fields??finderDraft?.fields??{ pickup:{ text:'',place:null }, dropoff:{ text:'',place:null } });
  const [country,setCountry]=useState(()=>draft?.country??finderDraft?.country??initialCountry());
  const [fare,setFare]=useState<FareDraft>(()=>draft?.fare??{currency:defaultCurrency(country),seat:'0'});
  const [picking,setPicking] = useState<RideEndpoint | null>(null);
  const [departure,setDeparture] = useState(() => draft?.departure??browserInput(new Date(Date.now()+(offer ? 7200000 : 0))));
  const today = browserInput(new Date()).slice(0,10);
  const [travelDate,setTravelDate] = useState(()=>finderDraft?.travelDate??today);
  const [travelZone,setTravelZone]=useState(()=>finderDraft?.travelZone??browserZone);
  const [seats,setSeats] = useState(draft?.seats??finderDraft?.seats??1);
  const [community,setCommunity] = useState(draft?.community??'');
  const [membershipNext,setMembershipNext]=useState<MembershipReturn|null>(null);
  const needsMembership=!!data.billing?.enabled&&!data.billing.entitled;
  const offerReturn=()=>({returnTo:'/offer/new',returnState:{offerDraft:{fields,country,fare,departure,seats,community}}});
  const command=useCommand(()=>setMembershipNext(offerReturn()));
  const [results,setResults] = useState<(DayResults & {page:number;pins?:RidePins}) | null>(null);
  const [error,setError] = useState('');
  const [searching,setSearching] = useState(false);
  const [stoppingAlert,setStoppingAlert]=useState(false);
  const pendingSearch = useRef<AbortController | null>(null);
  useEffect(() => () => pendingSearch.current?.abort(),[]);
  useEffect(()=>{
    if(offer||!admitted||!data.actor||!renewAlert)return;
    const saved=cachedRideAlerts(data.actor.id).find(item=>item.id===renewAlert);
    if(!saved)return;
    setFields({pickup:{text:saved.pickupLabel,place:{id:'alert-pickup',label:saved.pickupLabel,point:saved.pins.pickup}},dropoff:{text:saved.dropoffLabel,place:{id:'alert-dropoff',label:saved.dropoffLabel,point:saved.pins.dropoff}}});
    setCountry(saved.country??initialCountry());setTravelDate(saved.date<today?today:saved.date);setTravelZone(saved.timeZone);setSeats(saved.seats);setResults(null);
  },[renewAlert,offer,admitted,data.actor?.id,today]);
  useEffect(()=>{
    if(offer||!admitted||!data.actor||!requestedAlert)return;
    pendingSearch.current?.abort();const request=new AbortController();pendingSearch.current=request;setSearching(true);setError('');setResults(null);
    void (async()=>{try{
      const alert=await api<RideAlert>('managed/ride-alerts/'+encodeURIComponent(requestedAlert),undefined,undefined,request.signal);
      if(request.signal.aborted)return;
      cacheRideAlert(data.actor!.id,alert);
      const country=alert.country??initialCountry();
      setFields({pickup:{text:alert.pickupLabel,place:{id:'alert-pickup',label:alert.pickupLabel,point:alert.pins.pickup}},dropoff:{text:alert.dropoffLabel,place:{id:'alert-dropoff',label:alert.dropoffLabel,point:alert.pins.dropoff}}});
      setCountry(country);setTravelDate(alert.date);setTravelZone(alert.timeZone);setSeats(alert.seats);setPicking(null);
      const result=await api<DayResults>('managed/search',{date:alert.date,timeZone:alert.timeZone,seats:alert.seats,pins:alert.pins,page:0,country},undefined,request.signal);
      if(!request.signal.aborted)setResults({...result,rides:[...result.rides].sort(rankByRoute),page:0,pins:alert.pins,alert});
    }catch(failure){if(!request.signal.aborted)setError((failure as Error).message);}finally{if(pendingSearch.current===request){pendingSearch.current=null;setSearching(false);}}})();
    return ()=>request.abort();
  },[requestedAlert,offer,admitted,data.actor?.id]);
  const vehicle = useQuery({ queryKey: ['managed-vehicle',data.actor?.id], enabled: admitted && offer && !!data.actor,
    queryFn: () => api<ManagedVehicle | null>('managed/vehicle') });
  const routeQuery=useRoadRoute(fields.pickup.place,fields.dropoff.place,admitted && !!data.actor && data.roadPreview && !picking,
    offer&&Number.isFinite(Date.parse(departure))?browserInstant(departure):undefined);
  const route=routeQuery.data;
  if (!admitted) return <>
    <PageTitle title="Bookings are currently closed" description="You can still look up addresses and plan a journey."/>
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
  const validVehicle = !vehicle.data?.driver_suspended && (vehicle.data?.state === 'pending' || (vehicle.data?.state === 'approved' &&
    !!vehicle.data.valid_until && Date.parse(vehicle.data.valid_until)>Date.now()));
  const { pickup, dropoff } = fields;
  const pins = [pickup.place,dropoff.place].flatMap(place => place ? [place.point] : []);
  const ready = pickup.place && dropoff.place && pickup.place.point.some((part,index) => part !== dropoff.place?.point[index]);
  const pinsEntered = !!(pickup.text.trim() || dropoff.text.trim());
  const alternatives=[...(results?.alternativeRides ?? results?.nextRides ?? [])].sort((a,b)=>
    rankByRoute(a,b)||Math.abs(dayOffset(a,travelDate))-Math.abs(dayOffset(b,travelDate)) ||
    Date.parse(a.match?.estimatedPickup ?? a.departure)-Date.parse(b.match?.estimatedPickup ?? b.departure));
  async function searchDay(page: number, routePins?: RidePins) {
    pendingSearch.current?.abort();
    const request = new AbortController();
    pendingSearch.current = request;
    setSearching(true); setError('');
    if (!page) setResults(null);
    try {
      const remember=!!routePins&&(!page||!results?.rides.length);
      const result = await api<DayResults>('managed/search',{date:travelDate,timeZone:travelZone,seats,pins:routePins,page,country,
        ...(remember?{remember:true,alertLabels:{pickup:pickup.text.trim().slice(0,300)||'Saved pickup',dropoff:dropoff.text.trim().slice(0,300)||'Saved destination'}}:{})},undefined,request.signal);
      if (request.signal.aborted) return;
      setResults(previous => ({ ...result, rides:(page && previous ? [...previous.rides,...result.rides] : result.rides).sort(rankByRoute),page,pins:routePins }));
      if(result.alert){cacheRideAlert(data.actor!.id,result.alert);void client.invalidateQueries({queryKey:['ride-alerts',data.actor!.id]});}
    } catch (failure) { if (!request.signal.aborted) setError((failure as Error).message); }
    finally {
      if (pendingSearch.current===request) { pendingSearch.current=null; setSearching(false); }
    }
  }
  async function stopAlert(id:string){setStoppingAlert(true);setError('');try{await api('managed/ride-alerts/'+id+'/cancel',{});forgetRideAlert(data.actor!.id,id);setResults(current=>current?.alert?.id===id?{...current,alert:undefined}:current);await client.invalidateQueries({queryKey:['ride-alerts']});}catch(failure){setError((failure as Error).message);}finally{setStoppingAlert(false);}}
  function clearSearch() {
    pendingSearch.current?.abort();
    pendingSearch.current=null;
    setSearching(false);
    setResults(null);
  }
  function select(slot: RideEndpoint, place: RoadPlace) {
    setFields(current => ({ ...current, [slot]: { text:place.label,place } }));
    setPicking(null); setError(''); clearSearch();
  }
  function pin(slot: RideEndpoint, point: Point) {
    if (!isWorldPoint(point)) { setError('Choose valid latitude and longitude.'); return false; }
    if (!withinCountryExtent(country,point)) { setError('Choose a location within the selected country.'); return false; }
    select(slot,{ id:'pin:' + point.join(','), label:fields[slot].text.trim() || `${endpointLabels[slot]} pin`, point });
    return true;
  }
  function address(slot: RideEndpoint) {
    return <Address label={endpointLabels[slot]} field={fields[slot]} canSearch={data.roadPreview} picking={picking === slot} country={country} locate={slot==='pickup'}
      onText={text => { setFields(current => ({ ...current, [slot]: { text,place:null } })); clearSearch(); }}
      onSelect={place => select(slot,place)} onPick={() => setPicking(current => current === slot ? null : slot)}
      onCoordinates={point => pin(slot,point)}/>;
  }
  return <>
    {notice==='ride-unavailable' && !offer && <p className="notice" role="status">You’re signed in. That ride is no longer available. Search for another ride below.</p>}
    {notice==='alert-expired'&&!offer&&<p className="notice" role="status">Your ride alert has expired. Search for your journey again to start a fresh alert.</p>}
    <div className="journey-grid planner-workspace"><PlannerSheet><form className="panel form-panel ride-form" onSubmit={async event => {
      event.preventDefault(); setError(''); setResults(null);
      if (picking || searching) return;
      if (!offer) {
        if (pinsEntered && (!ready || !pickup.place || !dropoff.place)) { setError('Choose two different locations to match a route.'); return; }
        await searchDay(0,pickup.place && dropoff.place ? { pickup:pickup.place.point,dropoff:dropoff.place.point } : undefined);
        return;
      }
      if (!ready || !pickup.place || !dropoff.place) return;
      if(needsMembership){setMembershipNext(offerReturn());return;}
      const seatMinor=toMinor(fare.seat,fare.currency);
      if (seatMinor===null) {
        setError('Enter a valid price per seat.'); return;
      }
      const endpoints = { pickup:{ label:pickup.place.label,point:pickup.place.point },
        dropoff:{ label:dropoff.place.label,point:dropoff.place.point } };
      const published = await command.run<{ id: string }>('managed/publish', { ...endpoints,departure:browserInstant(departure),seats,community:community || null,
        country,contribution:{currency:fare.currency,seatMinor} });
      if (published) navigate('/trip/' + published.id);
    }}>
      <h1 className="planner-title">{offer ? "Offer a ride" : "Find a ride"}</h1>
      <nav className="trip-tabs" aria-label="Choose a journey action"><Link to="/find" className={!offer?"selected":""} aria-label="Find a ride">Find</Link><Link to="/offer/new" className={offer?"selected":""} aria-label="Offer a ride">Offer</Link></nav>
      {offer && vehicle.data?.driver_suspended&&<p className="notice">Driver access is suspended. Contact RideNSync support.</p>}{offer && !validVehicle && <Link className="secondary" to="/driver">Driver and vehicle verification</Link>}
      {offer && vehicle.data?.state === 'pending' && <p>Vehicle details submitted. Riders will see that review is pending.</p>}
      <Failure value={vehicle.error?.message}/>
      <CountrySelect country={country} onChange={value=>{
        setCountry(value); setFields({pickup:{text:'',place:null},dropoff:{text:'',place:null}}); setPicking(null);
        clearSearch(); setFare({currency:defaultCurrency(value),seat:'0'});
      }}/>
      <div className="route-fields connected-addresses">{address('pickup')}{address('dropoff')}</div>
      {offer ? <label>Departure<input type="datetime-local" required value={departure} onChange={event => setDeparture(event.target.value)}/></label> :
        <div className="travel-date-control"><div className="travel-date-heading"><label htmlFor="ride-travel-date">Travel date</label>
          <button type="button" className="travel-today" aria-pressed={travelDate===today} disabled={searching} onClick={() => { setTravelDate(today); clearSearch(); }}>Travel today</button></div>
          <input id="ride-travel-date" type="date" min={today} required value={travelDate}
            disabled={searching} onChange={event => { setTravelDate(event.target.value); clearSearch(); }}/></div>}
      <small>Local time · {(offer?browserZone:travelZone).replaceAll('_',' ')}</small>

      {route && <div className="route-summary"><span role="status"><strong>{(route.metres/1000).toLocaleString(undefined,{maximumFractionDigits:1})} km</strong><span>{Math.ceil(route.seconds/60).toLocaleString()} min driving</span></span><button type="button" className="location-action view-route" onClick={revealJourneyMap}>View map</button></div>}
      {routeQuery.isFetching && <small role="status">Calculating road route…</small>}
      {routeQuery.isError && <div className="route-preview-error"><small>{routeQuery.error.message}</small><button type="button" className="location-action" onClick={()=>void routeQuery.refetch()}>Retry route</button></div>}
      <label>Seats<select value={seats} onChange={event => { setSeats(Number(event.target.value)); clearSearch(); }}>
        {Array.from({ length: offer ? vehicle.data?.seat_limit || 1 : 6 },(_,i) => <option key={i}>{i+1}</option>)}</select></label>
      {offer && <FareFields draft={fare} change={setFare} seats={seats} country={country}/>}
      {offer && <label>Who can see this ride?<select value={community} onChange={event => setCommunity(event.target.value)}>
        <option value="">General platform</option>
        {data.communities.filter(group => group.status === 'approved').map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></label>}
      <button className="primary wide planner-primary" disabled={!!picking || searching || command.busy || (offer && ((!validVehicle&&!needsMembership) || !ready))}>
        {searching || command.busy ? <><CircleNotch className="loading-spinner" size={20}/>Checking…</> : offer ? 'Offer ride' : 'Search rides'}
      </button>
      {!offer&&ready&&<small className="ride-alert-hint">If no ride matches, we’ll save your search for up to 7 days. You can stop alerts in Profile.</small>}
      {!offer && pinsEntered && <button type="button" className="secondary" disabled={searching || !travelDate}
        onClick={() => void searchDay(0)}>Show all rides for this date</button>}
      <Link className="text-link" to="/journey">Journey planner</Link>
      <Link className="text-link" to="/about-us">About us</Link>
      {data.actor?.owner&&<Link className="text-link" to="/admin" target="_blank" rel="noopener">Administration</Link>}
      {offer && <Link className="text-link" to="/journey/offer">Save a private journey draft</Link>}
      <Failure value={error || command.failure}/>
    </form>
    {!!results && <section className="results-panel list-stack" aria-live="polite"><h2>Available rides</h2>{results.pins && <p className="results-summary">{pickup.text} → {dropoff.text}</p>}
      {results.partial && <p>Showing rides that pass near your pickup and drop-off. Shared-route estimates are unavailable for this search.</p>}
      {results.rides.length === 0 && <p>{results.more ? 'Check the next set of rides for more matches.' :
        `No rides with ${seats} ${seats===1?'seat':'seats'} available ${results.pins?'match this route ':''}on ${travelDate}.`}</p>}
      {results.alert&&<div className="ride-alert-confirmation"><strong>Ride alert active</strong><p>We’ll notify you when a matching ride becomes available, until {browserDate(results.alert.expiresAt)}.</p><button className="secondary" disabled={stoppingAlert} onClick={()=>void stopAlert(results.alert!.id)}>{stoppingAlert?'Stopping…':'Stop alert'}</button></div>}
      {results.alert===null&&<p>Couldn’t save this search. <Link className="document-link" to="/profile">Manage your ride alerts</Link> or choose a date within the next 30 days.</p>}
      {results.rides.length===0 && alternatives.length>0 && <div className="section-heading"><div><h3>Rides on nearby dates</h3><p>Available trips within seven days of your selected date.</p></div></div>}
      {results.rides.length===0 && !results.more && alternatives.length===0 && <div className="empty-results"><MagnifyingGlass weight="duotone" size={28}/><p>Try another date or fewer seats.</p></div>}
      {(results.rides.length ? results.rides : alternatives).map(trip => <article className="ride-row" key={trip.id}><div>
        {results.rides.length===0 && dayOffset(trip,travelDate)!==0 && <span className="date-offset">{dateDistanceLabel(dayOffset(trip,travelDate))}</span>}
        <h3>{trip.pickup} → {trip.dropoff}</h3>
        {trip.state==='active'&&<div className="in-progress-ride"><span><CirclePlay size={17} weight="fill"/> Journey in progress</span><small>Driver departed {browserDate(trip.departure)}</small></div>}
        <p className="identity-name">{trip.driver}<IdentityBadges member={trip.driver_member} verified={trip.driver_verified}/><RatingBadge value={trip.driver_rating} count={trip.driver_rating_count}/></p>
        <p>{trip.match?.estimatedPickup ? 'Estimated pickup ' + browserDate(trip.match.estimatedPickup) :
          browserDate(trip.departure)} · {trip.available} seats available · {seatPrice(trip.match?.fareMinor ?? trip.fare_minor ?? 0,trip.currency || 'INR')}</p>
        {trip.match && <p>{routePercentage(trip)!==undefined&&<strong className="route-match-indicator">About {routePercentage(trip)}% of your route · </strong>}
          {accessDistance(trip.match.sharedMetres)} on this ride · {accessDistance(trip.match.pickupDistance)} to pickup ·
          {' '}{accessDistance(trip.match.dropoffDistance)} from drop-off</p>}
        {trip.verification === 'pending' && <p>Driver and vehicle review pending</p>}</div>
        <Link className="secondary" to={'/trip/' + trip.id} state={rideSelection(trip,results.pins,{fields,country,seats,travelDate,travelZone})}
          onClick={event=>{if(needsMembership){event.preventDefault();setMembershipNext({returnTo:'/trip/'+trip.id,returnState:rideSelection(trip,results.pins,{fields,country,seats,travelDate,travelZone})});}}}>See ride</Link></article>)}
      {results.more && <button className="secondary" disabled={searching} onClick={() => void searchDay(results.page+1,results.pins)}>Show more rides</button>}
    </section>}</PlannerSheet>
<JourneyMap realLines={route?.lines ?? []} pins={pins} styleUrl={data.mapStyle} caption={route?'Road route':routeQuery.isFetching?'Calculating route…':'Street map'} country={country}
      routeSummary={route?`${(route.metres/1000).toFixed(1)} km · ${Math.ceil(route.seconds/60)} min`:undefined}
      selection={picking ? { label:endpointLabels[picking], point:fields[picking].place?.point,
        onPick:point => pin(picking,point), onCancel:() => setPicking(null) } : null}/></div>
    <MembershipPrompt next={membershipNext} onClose={()=>setMembershipNext(null)}/>
  </>;
}

const rideStatuses = {
  active:{ label:'Active',Icon:CirclePlay },
  cancelled:{ label:'Cancelled',Icon:CircleX },
  completed:{ label:'Completed',Icon:CircleCheck },
  pending:{ label:'Request pending',Icon:Clock3 },
  declined:{ label:'Declined',Icon:CircleX },
  'no-show':{ label:'No-show',Icon:UserRoundX },
  scheduled:{ label:'Scheduled',Icon:CalendarClock },
  confirmed:{ label:'Confirmed',Icon:CircleCheck },
  expired:{ label:'Departure passed',Icon:Clock3 },
} as const;

function rideListStatus(trip:ManagedTrip):keyof typeof rideStatuses {
  if (trip.state==='cancelled' || trip.booking_state==='cancelled') return 'cancelled';
  if (trip.booking_state==='declined' || trip.booking_state==='no-show') return trip.booking_state;
  if (trip.state==='completed' || trip.booking_state==='completed') return 'completed';
  if (trip.booking_state==='pending') return 'pending';
  if (trip.state==='active') return 'active';
  if (trip.state==='published' && Date.parse(trip.departure)<=Date.now()) return 'expired';
  return trip.is_driver ? 'scheduled' : 'confirmed';
}

export function ManagedRideList({ data }: { data: Bootstrap }) {
  const reroute=useCommand();
  const trips = useQuery({ queryKey: ['managed-mine',data.actor?.id], enabled: !!data.actor,
    queryFn: () => api<(ManagedTrip&{advice?:{label:string;gain:number;metres:number}})[]>('managed/my-trips'), refetchInterval: 15000 });
  if (!data.actor) return <SignIn/>;
  return <><PageTitle title="My rides" description="Manage trips and seat requests." action={<Link className="primary" to="/offer/new">Offer a ride</Link>}/>
    <Failure value={trips.error?.message}/>
    {trips.isPending && <BrandLoading label="Loading rides…"/>}
    {trips.data?.length === 0 && <p>Your published rides and seat requests will appear here.</p>}
    <Failure value={reroute.failure}/><div className="list-stack">{trips.data?.map(trip => {
      const status=rideListStatus(trip);
      const {label,Icon}=rideStatuses[status];
      return <div className="my-ride-entry" key={trip.id}>{trip.is_driver&&trip.advice&&<section className="notice"><strong>{trip.advice.label} · +{trip.advice.gain} potential riders</strong>
          <p>{(trip.advice.metres/1000).toFixed(1)} km · Same estimated arrival minute ({new Date(trip.arrival).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}). Based on active ride searches. No guaranteed bookings.</p>
          <button className="secondary" disabled={reroute.busy} onClick={()=>{if(window.confirm('Switch this ride to the suggested route?'))void reroute.run('managed/switch-route',{id:trip.id});}}>Switch route</button></section>}<Link className="ride-row my-ride-row" to={'/trip/' + trip.id}>
        <div className="my-ride-main"><h3>{trip.pickup} → {trip.dropoff}</h3><p>{browserDate(trip.departure)} · {seatPrice(trip.fare_minor ?? 0,trip.currency || 'INR')}</p></div>
        <div className="my-ride-statuses">
          <span className={`ride-status ride-status-${status}`}><Icon size={16} aria-hidden="true"/>{label}</span>
          {trip.is_driver && <span className="ride-status ride-driver"><CarFront size={16} aria-hidden="true"/>Driver</span>}
        </div>
        <ChevronRight className="my-ride-chevron" size={18} aria-hidden="true"/>
      </Link><div className="my-ride-entry-actions"><Link className="text-link" to={'/safety?ride='+trip.id}>Report concern</Link>
        {['published','active'].includes(trip.state)&&(trip.is_driver||trip.booking_state==='confirmed'||trip.booking_state==='completed')&&<Link className="text-link" to={'/trip/'+trip.id+'/chat'}>Ride chat</Link>}
        {(trip.state==='completed'||trip.booking_state==='completed')&&<Link className="text-link" to={'/trip/'+trip.id}>Rate ride</Link>}
      </div></div>;
    })}</div>
  </>;
}

function LiveTracking({ trip,participant,styleUrl,navigationPrompt,onNavigationPrompted }: { trip:ManagedTrip;participant:boolean;styleUrl:string;navigationPrompt:boolean;onNavigationPrompted:()=>void }) {
  const client = useQueryClient();
  const sharingKey='safar-active-sharing:'+trip.id;
  const rememberedSharing=()=>{try{return sessionStorage.getItem(sharingKey)||'';}catch{return '';}};
  const [sharingId,setSharingId] = useState(()=>{const saved=rememberedSharing();return trip.sharing_id===undefined||saved===trip.sharing_id?saved:'';});
  const [error,setError] = useState('');
  const [clock,setClock] = useState(Date.now);
  const command = useCommand();
  const active = trip.state === 'active';
  const position = useQuery({ queryKey: ['managed-location',trip.id], enabled: active && participant,
    queryFn: () => api<{ position: ManagedLocation | null;lastUpdatedAt?:string|null;traffic?:TrafficSnapshot|null }>('managed/trips/' + trip.id + '/location'),
    refetchInterval: 5000, gcTime: 0, retry: false });
  useEffect(()=>{if(trip.sharing_id!==undefined)setSharingId(current=>{
    if(current&&trip.sharing_id===current)return current;
    const saved=rememberedSharing();return saved===trip.sharing_id?saved:'';
  });},[trip.sharing_id,sharingKey,navigationPrompt]);
  useEffect(() => {
    if (!active || !participant) return;
    const timer = window.setInterval(() => setClock(Date.now()),5000);
    return () => window.clearInterval(timer);
  },[active,participant]);
  useEffect(() => {
    if (!active || !trip.is_driver || !sharingId) return;
    if (!navigator.geolocation) {setError('Location sharing is unavailable in this browser.');return;}
    let sending = false;
    let last = 0;
    let closed = false;
    let queued:GeolocationPosition|undefined;
    const controller = new AbortController();
    const send=(item:GeolocationPosition)=>{
      if (closed || Date.now()-last < 5000) return;
      if (sending) {queued=item;return;}
      if (item.coords.accuracy>150) { setError('Location accuracy is low. Keep this page open and try again outdoors.'); return; }
      last = Date.now();
      sending = true;
      void api('managed/trips/' + trip.id + '/location', { sharingId, point:[item.coords.longitude,item.coords.latitude],
        accuracy:item.coords.accuracy,capturedAt:new Date(item.timestamp).toISOString() }, undefined, controller.signal)
        .then(() => { if (!closed) setError(''); }).catch(failure => { if (!closed) setError(failure.message); })
        .finally(() => { sending=false;if(queued&&!closed){const next=queued;queued=undefined;send(next);} });
    };
    const unavailable=()=>{if(!closed)setError('Location permission or a current GPS fix is unavailable.');};
    const options={enableHighAccuracy:true,maximumAge:0,timeout:15000};
    const watch=navigator.geolocation.watchPosition(send,unavailable,options);
    const refresh=()=>{if(document.visibilityState==='visible' && navigator.onLine)navigator.geolocation.getCurrentPosition(send,unavailable,options);};
    const resume=()=>{last=0;refresh();};
    const heartbeat=window.setInterval(refresh,15000);
    document.addEventListener('visibilitychange',resume);window.addEventListener('online',resume);
    return () => { closed=true; controller.abort(); navigator.geolocation.clearWatch(watch);
      window.clearInterval(heartbeat);document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume); };
  }, [active,trip.id,trip.is_driver,sharingId]);
  useEffect(()=>{
    if(!active||!participant)return;
    const resume=()=>{if(document.visibilityState==='visible'){setClock(Date.now());void client.invalidateQueries({queryKey:['managed-location',trip.id]});
      void client.invalidateQueries({queryKey:['managed-trip',trip.id]});}};
    document.addEventListener('visibilitychange',resume);window.addEventListener('online',resume);
    return()=>{document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume);};
  },[active,participant,trip.id,client]);
  const update = position.data?.position;
  const current = update && !position.error && clock-Date.parse(update.capturedAt)<45000 ? update : null;
  const staleAt=position.data?.lastUpdatedAt??update?.capturedAt;
  const traffic=position.data?.traffic&&!position.error&&clock-Date.parse(position.data.traffic.observedAt)<16*60000?position.data.traffic:null;
  const markers:JourneyMarker[]=useMemo(()=>trip.itinerary?trip.itinerary.stops.map(stop=>({point:stop.point,kind:stop.completed?'completed':stop.kind==='start'?'start':stop.kind==='destination'?'destination':
    stop.actions.some(action=>action.kind==='pickup')&&stop.actions.some(action=>action.kind==='dropoff')?'meeting':stop.actions.some(action=>action.kind==='pickup')?'pickup':'dropoff'})):
    ((trip.bookings?.[0]?.meeting_segment)?[{point:trip.bookings[0].meeting_segment.pickup,kind:trip.bookings[0].picked_up_at?'completed':'pickup'},
      {point:trip.bookings[0].meeting_segment.dropoff,kind:trip.bookings[0].dropped_off_at?'completed':'dropoff'}]:[]),[trip.itinerary,trip.bookings]);
  const booking=!trip.is_driver?trip.bookings?.[0]:undefined;
  const routeStats=useMemo(()=>{if(!booking)return {segments:[],total:0,range:null};const lines=trip.lines??[];const segments=routeSegments(lines),total=pathLength(lines);
    return {segments,total,range:committedRange(segments,total,booking)};},[trip.lines,booking]);
  const hit=useMemo(()=>current&&booking?projectSegments(routeStats.segments,current.point,200).sort((a,b)=>a.metresFromPath-b.metresFromPath)[0]:undefined,[current?.point?.[0],current?.point?.[1],booking,routeStats]);
  if (!participant || !active) return trip.lines && <section className="list-stack">
    <JourneyMap realLines={trip.lines} markers={markers} styleUrl={styleUrl} caption="Planned route"/>
    {trip.is_driver&&<DriverJourney trip={trip} prompt={navigationPrompt} onPrompted={onNavigationPrompted}/>}
  </section>;
  const target=booking?.picked_up_at?routeStats.range?.end??routeStats.total:routeStats.range?.start??0;
  const passengerEta=booking&&hit&&trip.route_seconds&&routeStats.total>0 ?new Date(clock+trafficTravelSeconds(trip.route_seconds,hit.progress/routeStats.total,target/routeStats.total,traffic)*1000).toISOString():undefined;
  return <section className="list-stack live-ride-column"><div className="live-ride-header"><h2>Live ride</h2>
    {trip.is_driver && (sharingId ? <button className="secondary" disabled={command.busy} onClick={async () => {
      setSharingId(''); const stopped=await command.run('managed/stop-sharing',{ id:trip.id });if(!stopped)setSharingId(sharingId);
      else try{sessionStorage.removeItem(sharingKey);}catch{/* Optional storage. */}
      await client.invalidateQueries({ queryKey:['managed-location',trip.id] });
    }}>Stop location sharing</button> : <button className="primary" disabled={command.busy} onClick={async () => {
      if (!navigator.geolocation) { setError('This browser cannot share location.'); return; }
      const started = await command.run<{ sharingId: string }>('managed/share-start',{ id:trip.id });
      if (started) {try{sessionStorage.setItem(sharingKey,started.sharingId);}catch{/* Optional storage. */}setSharingId(started.sharingId);}
    }}>Share my location</button>)}</div>
    {trip.is_driver && <small>Keep this page open while sharing. If switching apps interrupts GPS, tracking resumes when you return.</small>}
    <Failure value={error || command.failure || position.error?.message}/>
    <p role="status">{current ? 'Updated ' + browserDate(current.capturedAt) + ' · accuracy ' + Math.round(current.accuracy) + ' m' : staleAt?'Location update delayed · last received '+browserDate(staleAt):'No recent location update.'}</p>
    {passengerEta&&<p>Estimated {booking?.picked_up_at?'drop-off':'pickup'} {browserDate(passengerEta)}{traffic?' · fleet traffic':''}</p>}
    {traffic?<div className="traffic-legend"><p>Fleet traffic · {Math.round(traffic.coverage*100)}% of route observed</p><span className="traffic-clear">Clear</span><span className="traffic-slow">Slow</span><span className="traffic-heavy">Heavy</span><small>Based on recent driver observations.</small></div>:<small>Live traffic is unavailable on this route. Showing baseline estimates.</small>}
    {trip.is_driver?<DriverJourney trip={trip} current={current?.point} prompt={navigationPrompt} onPrompted={onNavigationPrompted} traffic={traffic}>
      <JourneyMap realLines={trip.lines || []} markers={markers} traffic={traffic} livePosition={current?.point??null} styleUrl={styleUrl} caption={current ? 'Latest driver location' : staleAt?'Location update delayed':'Planned route'}/>
    </DriverJourney>:<JourneyMap realLines={trip.lines || []} markers={markers} traffic={traffic} livePosition={current?.point??null} styleUrl={styleUrl} caption={current ? 'Latest driver location' : staleAt?'Location update delayed':'Planned route'}/>}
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
  return <form className="form-panel pickup-verification-form" onSubmit={async event => {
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

const travelDistance=(metres:number)=>metres<1000?`${Math.round(metres)} m`:`${(metres/1000).toLocaleString(undefined,{maximumFractionDigits:1})} km`;
function DriverPassengerJourney({booking,trip,currency}:{booking:ManagedBooking;trip:ManagedTrip;currency:string}) {
  const full=trip.itinerary?.pathMetres||trip.route_metres||0;
  const start=booking.segment_start_mm,end=booking.segment_end_mm;
  const shared=start!=null&&end!=null&&Number(end)>Number(start)?(Number(end)-Number(start))/1000:booking.meeting_segment?.sharedMetres||full;
  if(!(shared>0))return null;
  const partial=full>0&&shared<full-10;
  const fullPrice=trip.fare_minor??0;
  const suggested=booking.fare_ceiling_minor??(partial?contributionForSegment(fullPrice,shared,full):fullPrice);
  return <div className="driver-passenger-journey"><p><strong>{travelDistance(shared)}</strong>{partial?` of your ${travelDistance(full)} journey`:' passenger journey'}</p>
    {partial&&fullPrice>0&&booking.state==='pending'&&<p className="segment-price-explanation">Shorter journey · Suggested <strong>{seatPrice(suggested,currency)}</strong> ({seatPrice(fullPrice,currency)} for the full route). You can negotiate.</p>}
  </div>;
}
function DriverMeetingPoints({match}:{match:RideMatch}) {
  return <div className="driver-meeting-points" aria-label="Passenger meeting points">
    {([{title:'Pickup',label:match.pickupLabel,point:match.pickup,walk:match.pickupWalk,distance:match.pickupDistance},{title:'Drop-off',label:match.dropoffLabel,point:match.dropoff,walk:match.dropoffWalk,distance:match.dropoffDistance}]).map(({title,label,point:[lon,lat],walk,distance})=><div className="driver-meeting-point" key={title}>
      <span>{title}</span><a className="document-link" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`}>{label||`${lat.toFixed(5)}, ${lon.toFixed(5)}`}</a>
      <small>{walk?`${accessDistance(walk.metres)} walk · ${Math.ceil(walk.seconds/60)} min`:`${accessDistance(distance)} from requested location`}</small>
    </div>)}
    {!!match.coveragePercent&&<small>About {match.coveragePercent}% of the passenger’s requested route.</small>}
  </div>;
}

export function ManagedRideDetail({ data }: { data: Bootstrap }) {
  const { id } = useParams();
  const selection = useLocation().state as RideSelection | null;
  const [seats,setSeats] = useState(selection?.seats ?? 1);
  const [offerDraft,setOfferDraft]=useState<string|null>(null);
  const [navigationPrompt,setNavigationPrompt]=useState(false);
  const [membershipNext,setMembershipNext]=useState<MembershipReturn|null>(null);
  const membershipShown=useRef(false);
  const needsMembership=!!data.billing?.enabled&&!data.billing.entitled;
  const command = useCommand(()=>setMembershipNext({returnTo:'/trip/'+id,returnState:selection}));
  const ride = useQuery({ queryKey: ['managed-trip',id,data.actor?.id], enabled: !!data.actor,
    queryFn: () => api<ManagedTrip>('managed/trips/' + id), refetchInterval: 10000 });
  const requestedPins=selection?.requestedPins ?? selection?.pins;
  const joinable=!!ride.data&&((ride.data.state==='published'&&Date.parse(ride.data.departure)>Date.now())||
    (ride.data.state==='active'&&Date.parse(ride.data.arrival)>Date.now()));
  const canPlan=!!data.actor && !needsMembership && !!requestedPins && !!ride.data && !ride.data.is_driver && joinable &&
    (!ride.data.bookings?.length || ride.data.bookings[0].state==='cancelled');
  const meetingPlan=useQuery({queryKey:['managed-meeting-plan',id,data.actor?.id,requestedPins,selection?.pins,seats],enabled:canPlan,
    staleTime:5*60*1000,retry:false,refetchOnWindowFocus:false,
    queryFn:({signal})=>api<MeetingPlan>('managed/trips/'+id+'/meeting-plan',{requested:requestedPins,proposed:selection?.pins,seats},undefined,signal)});
  useEffect(()=>{if(needsMembership&&joinable&&ride.data&&!ride.data.is_driver&&!ride.data.bookings?.length&&!membershipShown.current){
    membershipShown.current=true;setMembershipNext({returnTo:'/trip/'+id,returnState:selection});
  }},[needsMembership,joinable,ride.data,id,selection]);
  if (!data.actor) return <SignIn/>;
  const trip = ride.data;
  if (ride.error instanceof ApiError && [403,404].includes(ride.error.status)) {
    return <><PageTitle title="Ride unavailable" description="This ride may have departed, been cancelled, or be unavailable to your account."/>
      <section className="panel list-stack">
        <div className="row-actions"><Link className="primary" to="/find">Find another ride</Link>
          <Link className="secondary" to="/my-rides">My rides</Link></div>
      </section>
    </>;
  }
  if (!trip) return ride.isPending ? <BrandLoading label="Loading ride…"/> : <section className="panel list-stack">
    <Failure value={ride.error?.message}/>
    <div className="row-actions"><button className="primary" onClick={()=>void ride.refetch()}>Try again</button>
      <Link className="secondary" to="/find">Find another ride</Link></div>
  </section>;
  const ownBooking = !trip.is_driver ? trip.bookings?.[0] : undefined;
  const scheduled = trip.state === 'published' && Date.parse(trip.departure)>Date.now();
  const currency=trip.currency || 'INR';
  const paid=(trip.fare_minor ?? 0)>0;
  const proposedMatch=meetingPlan.data?.match ?? selection?.match;
  const listed=proposedMatch?.fareMinor ?? trip.fare_minor ?? 0;
  const requested=offerDraft===null ? listed : toMinor(offerDraft,currency);
  const activeItinerary=trip.state==='active' && !!trip.itinerary;
  const nextStop=trip.itinerary?.stops.find(stop=>!stop.completed && (stop.kind!=='start'||stop.actions.some(action=>!action.completed)));
  const nextBookings=new Set(nextStop?.actions.filter(action=>!action.completed).map(action=>action.bookingId));
  const bookingCard=(booking:ManagedBooking)=><article className="driver-booking-card" key={booking.id}><div className="driver-booking-heading"><div><h4 className="identity-name">{booking.name}<IdentityBadges member={booking.passenger_member}/></h4><RatingBadge value={booking.passenger_rating} count={booking.passenger_rating_count}/><p>{booking.seats} {booking.seats===1?'seat':'seats'}</p></div><span className={'driver-booking-state '+(booking.state==='confirmed'?'confirmed':'')}>{booking.state==='confirmed'&&booking.picked_up_at?'On board':booking.state}</span></div>
    {booking.state==="completed"&&booking.picked_up_at&&<RatingControl bookingId={booking.id} existing={booking.given_rating} role="passenger"/>}<DriverPassengerJourney booking={booking} trip={trip} currency={currency}/>
    {paid && <FareNegotiation key={booking.fare_revision} booking={booking} currency={currency} driver scheduled={joinable && !!data.managed?.open}/>}
    {booking.meeting_segment && ['pending','confirmed'].includes(booking.state) && <DriverMeetingPoints match={booking.meeting_segment}/>}
    {booking.passenger_phone && <a className="secondary driver-contact-action" href={'tel:' + booking.passenger_phone}>Call {booking.name}</a>}
    {booking.state === 'confirmed' && !booking.passenger_phone && ['published','active'].includes(trip.state) && <small>Passenger hasn’t shared a phone number.</small>}
    {booking.state === 'pending' && (scheduled||trip.state==='active') && <div className="row-actions">
      {!paid && <button className="primary" disabled={command.busy||!joinable} onClick={() => void command.run('managed/accept',{ id:booking.id })}>Accept</button>}
      <button className="secondary" disabled={command.busy} onClick={() => void command.run('managed/decline',{ id:booking.id })}>Decline</button>
    </div>}
    {trip.state === 'active' && booking.state === 'confirmed' &&
      (booking.picked_up_at ? <div className="row-actions"><span>Pickup verified</span>
        <button className="secondary" disabled={command.busy} onClick={() => {
          if (window.confirm('Has this passenger left the vehicle?')) void command.run('managed/drop-off',{ id:booking.id });
        }}>Mark dropped off</button></div> : <VerifyPickup bookingId={booking.id} tripId={trip.id}/>)}
  </article>;
  return <><PageTitle title={trip.pickup + ' → ' + trip.dropoff} description={trip.state==='active'?'Journey in progress · Departed '+browserDate(trip.departure):browserDate(trip.departure) + ' · ' + trip.state}/>
    <div className={'journey-grid'+(trip.is_driver?' driver-ride-layout':'')}><section className={'panel form-panel'+(trip.is_driver?' driver-ride-panel':'')}><h2>Ride details</h2>
      <div className="ride-driver-summary">
      {!trip.is_driver && ownBooking?.state==='confirmed' && ['published','active'].includes(trip.state) && <img
        className="driver-profile-photo" src={'/api/v1/managed/trips/'+trip.id+'/driver-photo'} alt="Driver’s submitted profile photo"
        width={72} height={72} loading="lazy" onError={event=>{event.currentTarget.hidden=true;}}/>}
      <div>{trip.is_driver?<p>Full-route price · {seatPrice(listed,currency)}</p>:<><p className="identity-name">Driver {trip.driver}<IdentityBadges member={trip.driver_member} verified={trip.driver_verified}/></p><p>{seatPrice(listed,currency)} · <RatingBadge value={trip.driver_rating} count={trip.driver_rating_count}/></p></>} {trip.vehicle && <p>{trip.vehicle} · {trip.plate}</p>}</div></div>
      {trip.verification === 'pending' && <p className="notice">Driver and vehicle review pending</p>}
      <Failure value={command.failure}/>
      {trip.is_driver ? <>
        {trip.state === 'published' && <>
          {!scheduled && <p className="notice">The scheduled departure has passed. This ride is hidden from passenger searches.</p>}
          <div className="row-actions driver-ride-controls"><button className="primary" disabled={command.busy}
            onClick={async() => {
              if(!window.confirm('Start this ride now? Confirmed passengers will be notified and location sharing will begin.'))return;
              const started=await command.run<{sharingId?:string}>('managed/start',{id});
              if(started){if(started.sharingId)try{sessionStorage.setItem('safar-active-sharing:'+id,started.sharingId);}catch{/* Storage is optional. */}setNavigationPrompt(true);}
            }}>Start ride</button>
          <button className="secondary" disabled={command.busy} onClick={() => {
            if (window.confirm('Cancel this ride and its seat requests?')) void command.run('managed/cancel-trip',{ id });
          }}>Cancel ride</button></div>
        </>}
        <div className="driver-booking-list">
          {activeItinerary ? <>{trip.bookings?.some(booking=>booking.state==='pending')&&<section className="driver-booking-group"><h3>Requests to join this journey</h3>{trip.bookings.filter(booking=>booking.state==='pending').map(bookingCard)}</section>}
            {nextBookings.size>0&&<section className="driver-booking-group"><h3>Next stop actions</h3>{trip.bookings?.filter(booking=>nextBookings.has(booking.id)).map(bookingCard)}</section>}
            {trip.bookings?.some(booking=>!nextBookings.has(booking.id)&&booking.state!=='pending')&&<section className="driver-booking-group"><h3>Other bookings</h3>{trip.bookings.filter(booking=>!nextBookings.has(booking.id)&&booking.state!=='pending').map(bookingCard)}</section>}</> :
            <section className="driver-booking-group"><h3>Seat requests</h3>{trip.bookings?.map(bookingCard)}</section>}
          {!trip.bookings?.length&&<p>No passenger requests yet.</p>}
        </div>
        {trip.state === 'active' && <button className="secondary driver-finish-button" disabled={command.busy} onClick={() => {
          if (window.confirm('Finish this ride and stop location sharing?')) void command.run('managed/finish',{ id });
        }}>Finish ride</button>}
        <div className="driver-alert-settings"><BrowserAlertControl actor={data.actor.id}/></div>
      </> : <>
        {ownBooking && <p role="status">Booking {ownBooking.state}</p>}{ownBooking?.state==="completed"&&ownBooking.picked_up_at&&<RatingControl bookingId={ownBooking.id} existing={ownBooking.given_rating} role="driver"/>}
        {ownBooking?.state==='pending'&&<div className="list-stack"><p className="in-progress-ride-note">You can request other matching rides while you wait. Your alternative requests will be cancelled when a ride is confirmed.</p><Link className="secondary" to="/find" state={selection?.finderDraft?{finderDraft:selection.finderDraft}:undefined}>Find more matching rides</Link></div>}
        {paid && ownBooking && <FareNegotiation key={ownBooking.fare_revision} booking={ownBooking} currency={currency} driver={false}
          scheduled={joinable && !!data.managed?.open}/>}
        {ownBooking?.dropped_off_at && <p>Dropped off at {browserDate(ownBooking.dropped_off_at)}</p>}
        {trip.driver_phone && <a className="secondary" href={'tel:' + trip.driver_phone}>Call driver</a>}
        {ownBooking?.state === 'confirmed' && !trip.driver_phone && ['published','active'].includes(trip.state) && <p>The driver hasn’t shared a phone number.</p>}
        {ownBooking?.meeting_segment && ['pending','confirmed'].includes(ownBooking.state) && <MeetingSegment match={ownBooking.meeting_segment} confirmed={ownBooking.state==='confirmed'}/>}
        {ownBooking && ['confirmed','completed'].includes(ownBooking.state) && <RideNavigation
          pickup={ownBooking.meeting_segment?.pickup ?? trip.pickup_point ?? trip.lines?.[0]?.[0]}
          dropoff={ownBooking.meeting_segment?.dropoff ?? trip.dropoff_point ?? trip.lines?.at(-1)?.at(-1)}
          destination={ownBooking.meeting_segment?.requestedPins?.dropoff}/>}
        {trip.state === 'active' && ownBooking?.state === 'confirmed' &&
          (ownBooking.picked_up_at ? <p>Pickup verified</p> : <PickupCode bookingId={ownBooking.id}/>)}
        {joinable && (!ownBooking || ownBooking.state === 'cancelled') && data.managed?.open && <>
          {trip.state==='active'&&<p className="in-progress-ride-note">The driver has already departed.{proposedMatch?.estimatedPickup?' Estimated arrival at your pickup '+browserDate(proposedMatch.estimatedPickup)+'.':''} {requestedPins?'You can request a seat at a meeting point ahead of the driver.':'Search with a pickup and destination to find a meeting point ahead of the driver.'}</p>}
          {meetingPlan.isFetching && <p role="status">Finding meeting points with the shortest walks…</p>}
          {meetingPlan.isError && <div className="route-preview-error"><small>Walking routes are unavailable. The suggested points use straight-line distances.</small><button type="button" className="location-action" onClick={()=>void meetingPlan.refetch()}>Retry walking routes</button></div>}
          {proposedMatch && <MeetingSegment match={proposedMatch}/>}
          <label>Seats<select value={seats} onChange={event => setSeats(Number(event.target.value))}>
            {Array.from({ length:trip.seats },(_,i) => <option key={i}>{i+1}</option>)}</select></label>
          {paid && <><label>Your offer per seat ({currency})<input type="number" inputMode="decimal" min="0" max={moneyInput(maxMinor,currency)}
            value={offerDraft ?? moneyInput(listed,currency)} step={10**(-currencyDigits(currency))} onChange={event=>setOfferDraft(event.target.value)}/></label>
            {requested!==null && <p>Proposed total for {seats} {seats===1?'seat':'seats'}: <strong>{formatContribution(requested*seats,currency)}</strong></p>}</>}
          <button className="primary" disabled={command.busy || (trip.state==='active'&&!requestedPins) || (canPlan && meetingPlan.isFetching) || (paid && requested===null)} onClick={() => {if(needsMembership){setMembershipNext({returnTo:'/trip/'+id,returnState:selection});return;}void command.run('managed/request',{
            id,seats,...(meetingPlan.data ? {meetingPlan:meetingPlan.data.token} : selection?.pins ? {pins:selection.pins,requestedPins} : {}),
            ...(paid ? {fareMinor:requested} : {}),...(selection?.journeyDate?{journeyDate:selection.journeyDate}:{}),
          });}}>Request seats</button>
        </>}
        {ownBooking && ((scheduled && ['pending','confirmed'].includes(ownBooking.state)) || (trip.state==='active'&&['pending','confirmed'].includes(ownBooking.state)&&!ownBooking.picked_up_at)) &&
          <button className="secondary" disabled={command.busy} onClick={() => {
            if (window.confirm('Cancel your seat request?')) void command.run('managed/cancel-booking',{ id:ownBooking.id });
          }}>Cancel seat request</button>}
      </>}
      <div className="row-actions ride-help-links"><Link className="text-link" to="/profile">Manage my ride phone number</Link>
      <Link className="text-link" to={trip.is_driver||ownBooking?"/safety?ride="+trip.id:"/safety"}>Report concern</Link>{["published","active"].includes(trip.state)&&(trip.is_driver||ownBooking?.state==="confirmed"||(ownBooking?.state==="completed"&&ownBooking.picked_up_at))&&<Link className="secondary" to={"/trip/"+trip.id+"/chat"}>Ride chat</Link>}</div>
    </section>
    <LiveTracking key={trip.id} trip={trip} participant={!!trip.is_driver || ownBooking?.state === 'confirmed'} styleUrl={data.mapStyle}
      navigationPrompt={navigationPrompt} onNavigationPrompted={()=>setNavigationPrompt(false)}/>
    </div>
    <MembershipPrompt next={membershipNext} onClose={()=>setMembershipNext(null)}/>
  </>;
}

function MeetingSegment({ match,confirmed=false }: { match:RideMatch;confirmed?:boolean }) {
  return <div className="list-stack"><strong>{confirmed?'Agreed meeting points':'Proposed meeting points on the route'}</strong>
    {match.coveragePercent && <small>These alternative meeting points cover about {match.coveragePercent}% of your requested route.</small>}
    <small>Confirm a safe stopping spot together.{!match.pickupWalk || !match.dropoffWalk ? ' Unrouted distances are straight-line estimates.' : ' Walking distances follow pedestrian routes.'}</small>
    {([{ label:'Pickup',point:match.pickup,distance:match.pickupDistance,walk:match.pickupWalk },
      { label:'Drop-off',point:match.dropoff,distance:match.dropoffDistance,walk:match.dropoffWalk }]).map(({ label,point:[lon,lat],distance,walk }) =>
      <a className="text-link" target="_blank" rel="noreferrer" key={label}
        href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`}>
        {label} pin · {walk ? `${accessDistance(walk.metres)} walk · ${Math.ceil(walk.seconds/60)} min` : `${accessDistance(distance)} from requested location`}</a>)}
  </div>;
}

function RideNavigation({pickup,dropoff,destination}:{pickup?:Point;dropoff?:Point;destination?:Point}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [intent,setIntent]=useState<'pickup'|'destination'>('pickup');
  if (!pickup || !dropoff) return null;
  const hasFinal=!!destination && destination.some((coordinate,index)=>coordinate!==dropoff[index]);
  const url=intent==='pickup' ? googleMapsDirections(pickup) : googleMapsDirections(hasFinal?destination!:dropoff,{origin:hasFinal?dropoff:undefined});
  function open(next:'pickup'|'destination') { setIntent(next); dialog.current?.showModal(); }
  return <section className="ride-navigation" aria-label="Directions">
    <h3>Directions</h3>
    <button type="button" className="secondary" onClick={()=>open('pickup')}><Navigation size={17} aria-hidden="true"/> Navigate to pickup</button>
    <button type="button" className="secondary" onClick={()=>open('destination')}><MapPin size={17} aria-hidden="true"/> Navigate to destination</button>
    <dialog ref={dialog} className="navigation-dialog" aria-labelledby="navigation-dialog-title">
      <h2 id="navigation-dialog-title">{intent==='pickup'?'Directions to pickup':'Directions to destination'}</h2>
      <p>{intent==='pickup'?'Choose your travel mode and arrive at the agreed pickup point on time.':hasFinal?'Get directions from the agreed drop-off point to your requested destination.':'Get directions to the agreed drop-off point.'}</p>
      <div className="row-actions"><a className="primary" href={url} target="_blank" rel="noreferrer" onClick={()=>dialog.current?.close()}>Open Google Maps</a>
        <button type="button" className="secondary" onClick={()=>dialog.current?.close()}>Close</button></div>
    </dialog>
  </section>;
}
