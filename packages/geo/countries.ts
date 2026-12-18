import data from './country-map.json' with { type: 'json' };
import type { Point } from '../contracts/road.ts';

type Bounds = [number,number,number,number];
interface Country {
  name:string;
  centre:Point;
  currencies:string[];
  bounds:Bounds|null;
  focus:Bounds|null;
}

export const countryMap=data as unknown as Record<string,Country>;
export function isCountryCode(value:string) {
  return /^[a-z]{2}$/.test(value) && Object.hasOwn(countryMap,value);
}
export function countryCurrency(code:string) {
  return countryMap[code]?.currencies[0];
}
export function withinCountryExtent(code:string, [lon,lat]:Point) {
  const country=countryMap[code];
  if (!country?.bounds) return true;
  const [west,south,east,north]=country.bounds;
  const centre=country.centre[0];
  const unwrapped=centre+((lon-centre+540)%360)-180;
  // Natural Earth is generalized. Allow a small margin near shorelines and borders.
  return unwrapped>=west-0.05 && unwrapped<=east+0.05 && lat>=south-0.05 && lat<=north+0.05;
}
