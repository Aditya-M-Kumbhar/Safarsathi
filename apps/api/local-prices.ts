import {paymentDigits} from '../../packages/contracts/billing.ts';
import {countryMap} from '../../packages/geo/countries.ts';
import {DomainError} from './market.ts';
import {z} from 'zod';

const unavailable=()=>new DomainError(503,'PRICE_UNAVAILABLE','Local payment is unavailable. No payment was taken.');
export function priceFor(country:string,unitsPerRupee:number){
  const currency=countryMap[country]?.currencies[0];
  if(!currency||!Number.isFinite(unitsPerRupee)||unitsPerRupee<=0)throw unavailable();
  const digits=paymentDigits[currency];
  if(digits===undefined)throw unavailable();
  return {currency,amount:(unitsPerRupee<1/80?10:30)*10**digits};
}
let cache:{at:number;rates:Record<string,number>}|undefined;
export async function quote(country:string){
  if(country==='in')return priceFor('in',1);
  const currency=countryMap[country]?.currencies[0];
  if(!currency||!process.env.BILLING_CURRENCIES?.split(',').map(s=>s.trim()).includes(currency))throw unavailable();
  if(!cache||Date.now()-cache.at>3600000){
    try{
      const response=await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/inr.json',{signal:AbortSignal.timeout(4000),redirect:'error'});
      if(!response.ok)throw unavailable();
      const data=z.object({date:z.iso.date(),inr:z.record(z.string(),z.number())}).parse(await response.json());
      if(Math.abs(Date.now()-Date.parse(data.date))>72*3600000)throw unavailable();
      cache={at:Date.now(),rates:data.inr};
    }catch{throw unavailable();}
  }
  return priceFor(country,cache.rates[currency.toLowerCase()]);
}
