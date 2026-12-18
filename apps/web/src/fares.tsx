import { useState } from 'react';
import type { ManagedBooking } from '../../../packages/contracts/managed.ts';
import { currencies, currencyDigits, formatContribution, suggestedSeatPrice, toMinor } from '../../../packages/pricing/contributions.ts';
import { Failure, useCommand } from './ui.tsx';

export type FareDraft = {currency:string;cost:string;seat:string};
export const moneyInput = (amount:number,currency:string) => String(amount/10**currencyDigits(currency));
const preferred:Record<string,string>={ in:'INR',us:'USD',gb:'GBP',ca:'CAD',au:'AUD',jp:'JPY',nz:'NZD',ch:'CHF',ae:'AED',sg:'SGD' };
export const defaultCurrency=(country:string)=>preferred[country] || 'EUR';
export const seatPrice=(amount:number,currency:string)=>amount ? formatContribution(amount,currency)+' / seat' : 'Free';

export function FareFields({ draft,change,seats }: { draft:FareDraft;change:(draft:FareDraft)=>void;seats:number }) {
  const cost=toMinor(draft.cost,draft.currency);
  const suggestion=cost===null ? 0 : suggestedSeatPrice(cost,seats);
  const fare=toMinor(draft.seat,draft.currency);
  const step=10**(-currencyDigits(draft.currency));
  return <fieldset className="fare-fields">
    <legend>Ride price</legend>
    <label>Currency<select value={draft.currency} onChange={event=>change({currency:event.target.value,cost:'',seat:'0'})}>
      {currencies.map(currency=><option key={currency} value={currency}>{currency}</option>)}
    </select></label>
    <label>Estimated total journey cost<input type="number" inputMode="decimal" min="0" step={step} value={draft.cost}
      placeholder="Fuel, tolls and eligible costs" onChange={event=>change({...draft,cost:event.target.value})}/></label>
    {cost!==null && cost>0 && <div className="row-actions"><span>Suggested {seatPrice(suggestion,draft.currency)}</span>
      <button type="button" className="secondary" onClick={()=>change({...draft,seat:moneyInput(suggestion,draft.currency)})}>Use suggested price</button></div>}
    <label>Price per seat<input type="number" inputMode="decimal" min="0" step={step} required value={draft.seat}
      onChange={event=>change({...draft,seat:event.target.value})}/></label>
    {fare!==null && fare>0 && <small>Passengers can suggest a lower price. Total for {seats} seats at the listed price: {formatContribution(fare*seats,draft.currency)}.</small>}
    {fare!==null && fare>suggestion && <Failure value="Enter a seat price within the estimated cost-sharing limit."/>}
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
