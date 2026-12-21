import { useEffect,useMemo,useRef,useState,type ReactNode } from 'react';
import { Check, CaretDown as ChevronDown, MapPin, NavigationArrow as Navigation } from '@phosphor-icons/react';
import type { DriverItinerary,ItineraryStop,ManagedTrip } from '../../../packages/contracts/managed.ts';
import type { Point } from '../../../packages/contracts/road.ts';
import { googleMapsDirections,navigationSections,suggestedNavigationMode,supportsMotorcycle,waypointLimit,type NavigationMode } from '../../../packages/geo/navigation.ts';
import { metresBetween,routeSegments } from '../../../packages/geo/geometry.ts';
import { remainingJourney,stopDwellSeconds } from '../../../packages/matching/itinerary.ts';
import { trafficTravelSeconds } from '../../../packages/matching/traffic.ts';
import type { TrafficSnapshot } from '../../../packages/contracts/managed.ts';
import { browserDate } from './ui.tsx';

const duration=(seconds:number)=>{
  const minutes=Math.ceil(seconds/60);
  return minutes>=60?`${Math.floor(minutes/60)} h ${minutes%60} min`:`${minutes} min`;
};
const distance=(metres:number)=>metres<1000?`${Math.round(metres)} m`:`${(metres/1000).toFixed(1)} km`;
function stopType(stop:ItineraryStop) {
  if(stop.kind==='start') return 'Starting point';
  if(stop.kind==='destination') return 'Final destination';
  const pickup=stop.actions.some(action=>action.kind==='pickup');
  const dropoff=stop.actions.some(action=>action.kind==='dropoff');
  return pickup&&dropoff?'Pickup and drop-off':pickup?'Pickup':'Drop-off';
}
function stopLocation(stop:ItineraryStop) {
  return stop.kind==='meeting'&&stop.label==='Meeting point'?`${stop.point[1].toFixed(5)}, ${stop.point[0].toFixed(5)}`:stop.label;
}
type Launch={version:string;end:string};
function preference(id:string,fallback:NavigationMode):NavigationMode {
  try {const saved=localStorage.getItem('safar-navigation-mode:'+id);if(saved==='driving'||saved==='two-wheeler'||saved==='choose')return saved;}catch{/* Optional storage. */}
  return fallback;
}
function rememberedLaunch(id:string):Launch|null {
  try {const saved=JSON.parse(sessionStorage.getItem('safar-navigation-launch:'+id)||'null');if(typeof saved?.version==='string'&&typeof saved?.end==='string')return saved;}catch{/* Optional storage. */}
  return null;
}

export function DriverJourney({trip,current,prompt,onPrompted,traffic,children}:{trip:ManagedTrip;current?:Point;prompt:boolean;onPrompted:()=>void;traffic?:TrafficSnapshot|null;children?:ReactNode}) {
  if(!trip.itinerary||!['published','active'].includes(trip.state))return <>{children}</>;
  return <JourneyControls key={trip.id} trip={trip} itinerary={trip.itinerary} current={current} prompt={prompt} onPrompted={onPrompted} traffic={traffic}>{children}</JourneyControls>;
}

function JourneyControls({trip,itinerary,current,prompt,onPrompted,traffic,children}:{trip:ManagedTrip;itinerary:DriverItinerary;current?:Point;prompt:boolean;onPrompted:()=>void;traffic?:TrafficSnapshot|null;children?:ReactNode}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [initial,setInitial]=useState(false);
  const [updated,setUpdated]=useState(false);
  const [mode,setMode]=useState(()=>preference(trip.id,suggestedNavigationMode(trip.vehicle_type,trip.seats)));
  const [launched,setLaunched]=useState<Launch|null>(()=>rememberedLaunch(trip.id));
  const [clock,setClock]=useState(Date.now);
  const active=trip.state==='active';
  const confirmedIds=useMemo(()=>itinerary.stops.flatMap(stop=>stop.actions.filter(action=>action.kind==='pickup').map(action=>action.bookingId)).sort(),[itinerary]);
  const previousPassengers=useRef<string[]|null>(null);
  const segments=useMemo(()=>routeSegments(trip.lines??[]),[trip.lines]);
  const remaining=useMemo(()=>remainingJourney(itinerary,trip.lines??[],current,segments),[itinerary,trip.lines,segments,current?.[0],current?.[1]]);
  const startFraction=itinerary.pathMetres>0?remaining.progress/itinerary.pathMetres:0;
  const remainingSeconds=traffic?trafficTravelSeconds(itinerary.routeSeconds,startFraction,1,traffic)+remaining.dwellSeconds:remaining.remainingSeconds;
  const next=remaining.stops[0];
  const sections=navigationSections(remaining.stops,waypointLimit(navigator.userAgent,navigator.maxTouchPoints));
  const section=sections[0]??[];
  const sectionEnd=section.at(-1);
  const changed=!!launched&&launched.version!==itinerary.version;
  const nextSection=changed&&!remaining.stops.some(stop=>stop.id===launched?.end);
  const origin=initial&&trip.pickup_point&&(!current||metresBetween(current,trip.pickup_point)<100)?trip.pickup_point:current;
  const options={origin,mode,country:trip.country_code,navigate:true};
  const fullURL=sectionEnd?googleMapsDirections(sectionEnd.point,{...options,waypoints:section.slice(0,-1).map(stop=>stop.point)}):undefined;
  const nextURL=next?googleMapsDirections(next.point,{...options,origin:current}):undefined;
  const distanceToNext=next&&itinerary.pathMetres>0?Math.max(0,next.progress-remaining.progress)/itinerary.pathMetres*itinerary.routeMetres:0;
  useEffect(()=>{
    if(!active)return;
    const timer=window.setInterval(()=>setClock(Date.now()),5000);
    return ()=>clearInterval(timer);
  },[active]);
  useEffect(()=>{
    if(!prompt||!active)return;
    let shown=false;
    try {const key='safar-navigation-prompt:'+trip.id;shown=!!sessionStorage.getItem(key);sessionStorage.setItem(key,'shown');}catch{/* Optional storage. */}
    if(!shown){setInitial(true);setUpdated(false);if(!dialog.current?.open)dialog.current?.showModal();}
    onPrompted();
  },[prompt,active,trip.id,onPrompted]);
  useEffect(()=>{
    const key='safar-journey-passengers:'+trip.id;
    let previous=previousPassengers.current;
    try{if(!previous){const saved:unknown=JSON.parse(sessionStorage.getItem(key)||'null');if(Array.isArray(saved)&&saved.every(value=>typeof value==='string'))previous=saved;}
      sessionStorage.setItem(key,JSON.stringify(confirmedIds));}catch{/* Optional storage. */}
    previousPassengers.current=confirmedIds;
    if(active&&previous&&confirmedIds.some(id=>!previous.includes(id))){
      setInitial(false);setUpdated(true);if(!dialog.current?.open)dialog.current?.showModal();
    }
  },[active,confirmedIds,trip.id]);
  function open() {setInitial(false);setUpdated(changed);if(!dialog.current?.open)dialog.current?.showModal();}
  function changeMode(value:NavigationMode){setMode(value);try{localStorage.setItem('safar-navigation-mode:'+trip.id,value);}catch{/* Optional storage. */}}
  function recordLaunch(end:ItineraryStop) {
    const value={version:itinerary.version,end:end.id};setLaunched(value);
    try{sessionStorage.setItem('safar-navigation-launch:'+trip.id,JSON.stringify(value));}catch{/* Optional storage. */}
    dialog.current?.close();
  }
  let elapsedDwell=0;
  const itineraryList=<ol>{itinerary.stops.map(stop=>{
    const seconds=itinerary.pathMetres>0?trafficTravelSeconds(itinerary.routeSeconds,active?startFraction:0,stop.progress/itinerary.pathMetres,traffic):0;
    const eta=new Date((active?clock:Date.parse(trip.departure))+(seconds+elapsedDwell)*1000);
    if(!stop.completed) elapsedDwell+=stopDwellSeconds(stop);
    return <li key={stop.id} className={stop.completed?'completed':''}><span className="itinerary-marker">{stop.completed?<Check size={13} aria-hidden="true"/>:<MapPin size={14} aria-hidden="true"/>}</span>
      <div><strong>{stopType(stop)}</strong><p>{stopLocation(stop)}</p>{stop.actions.map(action=><small key={action.bookingId+action.kind}>{action.completed?'Done · ':''}{action.kind==='pickup'?'Pickup':'Drop-off'} {action.name} · {action.seats} {action.seats===1?'seat':'seats'}</small>)}</div>
      <small>{stop.completed?'Completed':browserDate(eta.toISOString())}</small></li>;
  })}</ol>;
  return <><section className="panel driver-itinerary" aria-label="Driver itinerary">
    <div className="journey-summary-heading"><h3>{active?'Next stop':'Planned journey'}</h3><span>{remaining.stops.length} remaining</span></div>
    {next&&<div className="journey-next"><MapPin size={20} aria-hidden="true"/><div><strong>{stopType(next)}</strong><p>{stopLocation(next)}</p>
      {next.actions.filter(action=>!action.completed).map(action=><small key={action.bookingId+action.kind}>{action.kind==='pickup'?'Collect':'Drop off'} {action.name} · {action.seats} {action.seats===1?'seat':'seats'}</small>)}</div>
      <strong className="journey-next-distance">{distance(distanceToNext)}</strong></div>}
    <div className="journey-metrics"><strong>{distance(remaining.remainingMetres)}</strong><span>{duration(remainingSeconds)} estimated remaining{traffic?' · fleet traffic':''}</span></div>
    {active&&<>
      <progress max={Math.max(1,itinerary.pathMetres)} value={remaining.progress} aria-label="Estimated route progress"/>
      {remaining.deviated&&<small className="notice">Current location is away from the planned route. Check the next stop.</small>}
      {changed&&<small className="notice">{nextSection?'The next navigation section is ready.':'Your remaining stops changed. Reopen Google Maps for the updated route.'}</small>}
      <div className="row-actions driver-navigation-actions">
        <button type="button" className="primary" onClick={open} disabled={!sectionEnd}><Navigation size={17} aria-hidden="true"/> Open Google Maps</button>
        {next&&remaining.stops.length>1&&<a className="secondary" href={nextURL} target="_blank" rel="noreferrer" onClick={()=>recordLaunch(next)}>Navigate to next stop</a>}
      </div>
      {sections.length>1&&<small>Google Maps opens {section.length} of {remaining.stops.length} remaining stops. Reopen navigation after completing this section.</small>}
    </>}
    {!active&&<details className="journey-timeline"><summary>Full itinerary <ChevronDown size={16} aria-hidden="true"/></summary>{itineraryList}</details>}
    <dialog ref={dialog} className="navigation-dialog journey-sheet" aria-labelledby="driver-navigation-title">
      <h2 id="driver-navigation-title">{updated?'Your journey plan has been updated':initial?'Your journey is ready':'Journey navigation'}</h2>
      {updated?<><p>A new confirmed passenger or updated stop is included in your itinerary.</p><p className="journey-update-message"><Check size={20} weight="bold"/> <strong>Your original RideNSync route is preserved.</strong> Reopen Google Maps to include your updated stops when you can safely do so.</p></>:<p>{initial?'Your confirmed passenger stops are included in your planned journey.':'Open your remaining committed stops in Google Maps.'}</p>}
      <dl className="journey-sheet-stats"><div><dt>Remaining stops</dt><dd>{remaining.stops.length}</dd></div><div><dt>Confirmed passengers</dt><dd>{itinerary.confirmedPassengers}</dd></div>
        <div><dt>Planned added distance</dt><dd>0 km</dd></div><div><dt>Estimated stop time</dt><dd>{duration(remaining.dwellSeconds)}</dd></div></dl>
      {sections.length>1&&sectionEnd&&<p className="notice">This section includes {section.length} stops and ends at {stopLocation(sectionEnd)}. All later stops remain in your itinerary.</p>}
      <label>Navigation mode<select value={mode} onChange={event=>changeMode(event.target.value as NavigationMode)}><option value="driving">Car</option><option value="two-wheeler">Motorcycle or scooter</option><option value="choose">Choose in Google Maps</option></select></label>
      {!trip.vehicle_type&&<small>Suggested using offered seats. Choose the actual vehicle you are driving.</small>}
      {mode==='two-wheeler'&&!supportsMotorcycle(trip.country_code)&&<small>Google Maps will show available modes in this region.</small>}
      <small>Google Maps may choose different roads between the same stops.</small>
      <div className="row-actions">{sectionEnd&&<a className="primary" href={fullURL} target="_blank" rel="noreferrer" onClick={()=>recordLaunch(sectionEnd)}>Open Google Maps</a>}
        <button type="button" className="secondary" onClick={()=>dialog.current?.close()}>Continue in RideNSync</button></div>
    </dialog>
  </section>{children}{active&&<section className="panel journey-timeline active-itinerary-list" aria-label="Full itinerary"><h3>Full itinerary</h3>{itineraryList}</section>}</>;
}
