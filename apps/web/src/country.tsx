import { getAllCountries, getCountriesForTimezone } from 'countries-and-timezones';

const countries=Object.values(getAllCountries()).sort((a,b)=>a.name.localeCompare(b.name));
const region=new Intl.Locale(navigator.language).region;
const zones=getCountriesForTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone);
const detected=(zones.find(item=>item.id===region) ?? zones[0])?.id ?? region;

export function initialCountry() {
  try {
    const saved=localStorage.getItem('safar-address-country');
    if (saved=== '' || countries.some(item=>item.id.toLowerCase()===saved)) return saved!;
  } catch { /* Storage is optional. */ }
  return countries.some(item=>item.id===detected) ? detected!.toLowerCase() : '';
}

export function CountrySelect({ country,onChange }: { country:string;onChange:(value:string)=>void }) {
  return <label>Search country<select value={country} onChange={event=>{
    try { localStorage.setItem('safar-address-country',event.target.value); } catch { /* Storage is optional. */ }
    onChange(event.target.value);
  }}>
    <option value="">Worldwide</option>
    {countries.map(item=><option key={item.id} value={item.id.toLowerCase()}>{item.name}</option>)}
  </select></label>;
}
