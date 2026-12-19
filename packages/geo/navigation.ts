import type { Point } from '../contracts/road.ts';
import type { ItineraryStop } from '../contracts/managed.ts';

export type NavigationMode='driving'|'two-wheeler'|'choose';

// Google Maps two-wheeler coverage is country-dependent. Unknown regions use Maps' own mode chooser.
const motorcycleCountries=new Set('ar bd bj bo br cl co cr dz ec eg gh gt hk hn id in ke kh la lk mm mx my ng ni pe ph pk py rw sg tg th tn tw ug uy vn za'.split(' '));
export function supportsMotorcycle(country?:string) {return !!country && motorcycleCountries.has(country.toLowerCase());}
export function suggestedNavigationMode(vehicle:'car'|'motorcycle'|null|undefined,seats:number):NavigationMode {
  return vehicle==='car'?'driving':vehicle==='motorcycle'?'two-wheeler':seats===1?'two-wheeler':'driving';
}
export function waypointLimit(userAgent:string,touchPoints=0) {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)||(/Macintosh/i.test(userAgent)&&touchPoints>1)?3:9;
}
export function navigationSections(stops:ItineraryStop[],limit:number) {
  const sections:ItineraryStop[][]=[];
  const size=Math.max(1,Math.min(9,Math.floor(limit))+1);
  for(let from=0;from<stops.length;from+=size) sections.push(stops.slice(from,from+size));
  return sections;
}
export function googleMapsDirections(destination:Point,options:{origin?:Point;waypoints?:Point[];mode?:NavigationMode;country?:string;navigate?:boolean}={}) {
  const coordinates=([lon,lat]:Point)=>`${lat},${lon}`;
  const params=new URLSearchParams({api:'1',destination:coordinates(destination)});
  if(options.origin) params.set('origin',coordinates(options.origin));
  if(options.waypoints?.length) params.set('waypoints',options.waypoints.map(coordinates).join('|'));
  const supported=options.mode==='driving'||(options.mode==='two-wheeler'&&supportsMotorcycle(options.country));
  if(supported&&options.mode) params.set('travelmode',options.mode);
  if(options.navigate&&supported) params.set('dir_action','navigate');
  return 'https://www.google.com/maps/dir/?'+params.toString();
}
