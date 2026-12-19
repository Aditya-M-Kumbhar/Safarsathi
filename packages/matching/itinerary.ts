import type { DriverItinerary, ItineraryAction, ItineraryStop, ManagedBooking } from '../contracts/managed.ts';
import type { Point,RoadRoute } from '../contracts/road.ts';
import { metresBetween,pathLength,projectSegments,routeSegments } from '../geo/geometry.ts';

interface ItineraryInput {
  pickup:Point; dropoff:Point; pickupLabel:string; dropoffLabel:string; state:string;
  route:RoadRoute; bookings:ManagedBooking[];
}

export function committedRange(segments:ReturnType<typeof routeSegments>,length:number,booking:ManagedBooking) {
  if(booking.segment_start_mm!=null&&booking.segment_end_mm!=null)
    return {start:Math.max(0,Math.min(length,Number(booking.segment_start_mm)/1000)),end:Math.max(0,Math.min(length,Number(booking.segment_end_mm)/1000))};
  const match=booking.meeting_segment;
  if(!match)return {start:0,end:length};
  // Recover the route interval for legacy bookings using their committed coordinates in travel order.
  const starts=projectSegments(segments,match.pickup,100),ends=projectSegments(segments,match.dropoff,100);
  let index=0,bestStart:typeof starts[number]|undefined,score=Infinity,result={start:0,end:length};
  for(const end of ends){
    while(index<starts.length&&starts[index].progress<end.progress){const start=starts[index++];if(!bestStart||start.metresFromPath<bestStart.metresFromPath)bestStart=start;}
    if(bestStart&&bestStart.metresFromPath+end.metresFromPath<score){score=bestStart.metresFromPath+end.metresFromPath;result={start:bestStart.progress,end:end.progress};}
  }
  return result;
}

export function buildDriverItinerary(input:ItineraryInput):Omit<DriverItinerary,'version'> {
  const {route,pickup,dropoff,state}=input;
  const length=pathLength(route.lines);
  const relevant=input.bookings.filter(booking=>['confirmed','completed'].includes(booking.state));
  const segments=relevant.some(booking=>booking.meeting_segment&&booking.segment_start_mm==null)?routeSegments(route.lines):[];
  const stops:ItineraryStop[]=[
    {id:'start',point:pickup,label:input.pickupLabel,progress:0,kind:'start',actions:[],completed:state!=='published'},
    {id:'destination',point:dropoff,label:input.dropoffLabel,progress:length,kind:'destination',actions:[],completed:state==='completed'},
  ];
  function add(point:Point,progress:number,action:ItineraryAction,label?:string) {
    const stop=stops.find(item=>Math.abs(item.progress-progress)<1 && metresBetween(item.point,point)<1);
    if (stop) {stop.actions.push(action);if(stop.label==='Meeting point'&&label)stop.label=label;return;}
    stops.push({id:`meeting:${progress.toFixed(3)}:${point.join(',')}`,point,label:label||'Meeting point',progress,kind:'meeting',actions:[action],completed:false});
  }
  for (const booking of relevant) {
    const match=booking.meeting_segment;
    const first=match?.pickup ?? pickup, last=match?.dropoff ?? dropoff;
    const {start,end}=committedRange(segments,length,booking);
    const action={bookingId:booking.id,name:booking.name,seats:booking.seats};
    add(first,Math.max(0,Math.min(length,start)),{...action,kind:'pickup',completed:!!booking.picked_up_at||booking.state==='completed'},match?.pickupLabel);
    add(last,Math.max(0,Math.min(length,end)),{...action,kind:'dropoff',completed:booking.state==='completed'||!!booking.dropped_off_at},match?.dropoffLabel);
  }
  const order={start:0,meeting:1,destination:2};
  stops.sort((a,b)=>a.progress-b.progress||order[a.kind]-order[b.kind]||a.id.localeCompare(b.id));
  for (const stop of stops) {
    stop.actions.sort((a,b)=>(a.kind==='dropoff'?0:1)-(b.kind==='dropoff'?0:1)||a.bookingId.localeCompare(b.bookingId));
    const finished=stop.actions.every(action=>action.completed);
    if (stop.kind==='meeting') stop.completed=finished;
    else stop.completed=stop.completed && finished;
  }
  return {stops,pathMetres:length,routeMetres:route.metres,routeSeconds:route.seconds,
    confirmedPassengers:relevant.reduce((sum,booking)=>sum+booking.seats,0)};
}

export function stopDwellSeconds(stop:ItineraryStop) {
  return (stop.actions.some(action=>!action.completed && action.kind==='pickup')?45:0)+
    (stop.actions.some(action=>!action.completed && action.kind==='dropoff')?30:0);
}

export function remainingJourney(itinerary:DriverItinerary,lines:Point[][],current?:Point,preparedSegments?:ReturnType<typeof routeSegments>) {
  const stops=itinerary.stops.filter(stop=>!stop.completed && (stop.kind!=='start'||stop.actions.some(action=>!action.completed)));
  const floor=itinerary.stops.reduce((progress,stop)=>stop.completed ? Math.max(progress,stop.progress) : progress,0);
  const projections=current ? projectSegments(preparedSegments??routeSegments(lines),current,1000) : [];
  const nearest=projections.filter(hit=>hit.progress>=floor-50).sort((a,b)=>a.metresFromPath-b.metresFromPath || a.progress-b.progress)[0];
  const onRoute=!!nearest && nearest.metresFromPath<=200;
  const progress=onRoute ? Math.max(floor,nearest.progress) : floor;
  const ratio=itinerary.pathMetres>0 ? Math.max(0,1-progress/itinerary.pathMetres) : 0;
  const dwell=stops.reduce((sum,stop)=>sum+stopDwellSeconds(stop),0);
  return {stops,progress,remainingMetres:Math.round(itinerary.routeMetres*ratio),remainingSeconds:Math.round(itinerary.routeSeconds*ratio+dwell),
    dwellSeconds:dwell,deviated:!!current&&!onRoute,liveProgress:onRoute};
}
