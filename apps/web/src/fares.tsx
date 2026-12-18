import { useState } from 'react';
import type { ManagedBooking } from '../../../packages/contracts/managed.ts';
import { currencyDigits, formatContribution, maxMinor, toMinor } from '../../../packages/pricing/contributions.ts';
import { countryCurrency, countryMap } from '../../../packages/geo/countries.ts';
import { Failure, useCommand } from './ui.tsx';

export type FareDraft = {currency:string;seat:string};
export const moneyInput = (amount:number,currency:string) => String(amount/10**currencyDigits(currency));
export const defaultCurrency=(country:string)=>countryCurrency(country) || 'USD';
export const seatPrice=(amount:number,currency:string)=>amount ? formatContribution(amount,currency)+' / seat' : 'Free';

export function FareFields({ draft,change,seats,country }: { draft:FareDraft;change:(draft:FareDraft)=>void;seats:number;country:string }) {
  const fare=toMinor(draft.seat,draft.currency);
  const step=10**(-currencyDigits(draft.currency));
  const localCurrencies=countryMap[country]?.currencies ?? [];
  return <fieldset className="fare-fields">
    <legend>Ride price</legend>
    {localCurrencies.length>1 && <label>Currency<select value={draft.currency} onChange={event=>change({currency:event.target.value,seat:'0'})}>
      {localCurrencies.map(currency=><option key={currency} value={currency}>{currency}</option>)}
    </select></label>}
    <label>Price per seat<div className="price-input"><span aria-hidden="true">{draft.currency}</span><input type="number" inputMode="decimal" min="0" max={moneyInput(maxMinor,draft.currency)} step={step} required value={draft.seat}
      onChange={event=>change({...draft,seat:event.target.value})}/></div></label>
    <small>{fare!==null && fare>0 ? `${formatContribution(fare*seats,draft.currency)} for all ${seats} offered ${seats===1?'seat':'seats'}. ` : 'Enter 0 for a free ride. '}Passengers can negotiate their seat price.</small>
  </fieldset>;
}

export function FareNegotiation({ booking,currency,driver,scheduled }: { booking:ManagedBooking;currency:string;driver:boolean;scheduled:boolean }) {
  const command=useCommand();
  const [counter,setCounter]=useState<string|null>(null);
  const amount=booking.fare_minor ?? 0;
  const ceiling=booking.fare_ceiling_minor ?? 0;
  const myOffer=booking.fare_proposer===(driver?'driver':'passenger');
  const counterMinor=counter===null ? null : toMinor(counter,currency);
  return <div className="fare-negotiation list-stack">
    <p><strong>{seatPrice(amount,currency)}</strong> · {formatContribution(amount*booking.seats,currency)} total for {booking.seats} {booking.seats===1?'seat':'seats'}</p>
    {booking.state==='confirmed' && <small>Agreed price</small>}
    {scheduled && booking.state==='pending' && <>
      <small>{myOffer?'Waiting for a response':'New offer awaiting your response'}</small>
      {!myOffer && <div className="row-actions">
        <button className="primary" disabled={command.busy} onClick={()=>void command.run('managed/accept-fare',{id:booking.id,revision:booking.fare_revision})}>Accept offer</button>
        {ceiling>0 && <button className="secondary" disabled={command.busy} onClick={()=>setCounter(counter===null ? moneyInput(amount,currency):null)}>Counteroffer</button>}
      </div>}
      {!myOffer && counter!==null && <form className="form-panel" onSubmit={async event=>{
        event.preventDefault();
        if (counterMinor===null || counterMinor>ceiling || counterMinor===amount) return;
        if (await command.run('managed/counter-fare',{id:booking.id,revision:booking.fare_revision,fareMinor:counterMinor})) setCounter(null);
      }}>
        <label>New price per seat<input type="number" inputMode="decimal" min="0" max={moneyInput(ceiling,currency)}
          step={10**(-currencyDigits(currency))} required value={counter} onChange={event=>setCounter(event.target.value)}/></label>
        <button className="primary" disabled={command.busy || counterMinor===null || counterMinor===amount || counterMinor>ceiling}>Send counteroffer</button>
      </form>}
    </>}
    <Failure value={command.failure}/>
  </div>;
}
