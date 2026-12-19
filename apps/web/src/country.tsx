import { getAllCountries, getCountriesForTimezone } from 'countries-and-timezones';
import { isCountryCode } from '../../../packages/geo/countries.ts';

const countries=Object.values(getAllCountries()).filter(item=>isCountryCode(item.id.toLowerCase())).sort((a,b)=>a.name.localeCompare(b.name));
const region=new Intl.Locale(navigator.language).maximize().region;
const deviceZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones=getCountriesForTimezone(deviceZone);
const detected=(zones.find(item=>item.id===region) ?? zones[0])?.id ?? region;

export function initialCountry() {
  try {
    const saved=JSON.parse(localStorage.getItem('safar-country-preference') || 'null');
    if (saved?.zone===deviceZone && typeof saved.country==='string' && isCountryCode(saved.country)) return saved.country;
  } catch { /* Storage is optional. */ }
  return detected && isCountryCode(detected.toLowerCase()) ? detected.toLowerCase() : 'in';
}

export function CountrySelect({ country,onChange }: { country:string;onChange:(value:string)=>void }) {
  return <label className="country-chip"><span className="sr-only">Search country</span><select value={country} onChange={event=>{
    try { localStorage.setItem('safar-country-preference',JSON.stringify({zone:deviceZone,country:event.target.value})); } catch { /* Storage is optional. */ }
    onChange(event.target.value);
  }}>
    {countries.map(item=><option key={item.id} value={item.id.toLowerCase()}>{item.name}</option>)}
  </select></label>;
}
