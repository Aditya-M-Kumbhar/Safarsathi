import {paymentDigits} from '../../../packages/contracts/billing.ts';
import {Directory} from './operations.tsx';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { ArrowRight, CheckCircle, CreditCard, Receipt, Seal, SealCheck, ShieldCheck, Star, X } from '@phosphor-icons/react';
import type { BillingCheckout, BillingReceipt, BillingStatus } from '../../../packages/contracts/billing.ts';
import { api, type Bootstrap } from './api.ts';
import { Failure, PageTitle } from './ui.tsx';
import { AdminEmail } from './admin-email.tsx';

const money=(minor:number,currency='INR')=>{
  const fmt=new Intl.NumberFormat(undefined,{style:'currency',currency,currencyDisplay:'code'});
  return fmt.format(minor/10**paymentDigits[currency]);
};
const date=(value:string)=>new Date(value).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'});

export function AboutUs(){return <><PageTitle title="About RideNSync" description="Share the road. Make everyday journeys easier."/>
  <article className="panel list-stack policy-document"><section><h2>Why we built RideNSync</h2><p>Many of us travel in the same direction every day, often in cars with empty seats. RideNSync helps drivers and passengers find each other, share part of a journey and make better use of the vehicles already on the road.</p></section>
    <section><h2>How it works</h2><p>Choose your pickup, destination and travel date. Find rides travelling along a similar route, agree on a meeting point and request a seat. Drivers can offer their own journeys and coordinate with confirmed passengers through RideNSync.</p></section>
    <section><h2>Our commitment</h2><p>We aim to make carpooling simple, affordable and dependable. Our team works on smarter route matching, reliable booking, protection of personal information and practical journey tools.</p></section>
    <section><h2>Get in touch</h2><p>Questions, feedback or partnership enquiries are welcome at <a className="text-link" href="mailto:ridensyncofficial@gmail.com">ridensyncofficial@gmail.com</a>.</p></section></article></>;}

export function ContactUs(){return <><PageTitle title="Contact us" description="Get help with your RideNSync account or journey."/>
  <section className="panel form-panel"><h2>RideNSync support</h2><p>For account questions, payment enquiries, feedback or partnership requests, email our team with the relevant details.</p><a className="text-link" href="mailto:ridensyncofficial@gmail.com">ridensyncofficial@gmail.com</a><Link className="text-link" to="/safety">Safety centre</Link></section></>;}

function MembershipDescription({price}:{price?:string}){return <><div className="membership-intro"><img src="/ridensync-icon.png" alt="" width="48" height="48"/><h2>RideNSync membership</h2></div><div className="membership-price"><strong>{price??"₹30 in India"}</strong><span>membership<br/><b>31 days</b></span></div>
  <p>We want shared journeys to be affordable for everyone. Your small contribution helps pay for maps, route matching and the technology that keeps RideNSync running. Thank you for helping us make everyday travel a little easier.</p>
  <ul className="membership-benefits"><li><CheckCircle/>Request seats on matching rides</li><li><CheckCircle/>Publish your own rides</li><li><CheckCircle/>Keep your membership on your terms</li></ul>
  <small>Search rides for free. Ride fares are agreed separately with your driver.</small>
  <div className="policy-links"><Link className="text-link" to="/cancellation-and-refund-policy">Cancellation and refunds</Link><Link className="text-link" to="/privacy">Privacy Policy</Link><Link className="text-link" to="/terms">Terms of Service</Link></div></>;}

export function Pricing({enabled=false}:{enabled?:boolean}){return <><PageTitle title="Membership pricing" description="Affordable access to RideNSync."/>
  <section className="panel form-panel membership-card"><MembershipDescription/><p>{enabled?'One-time payments give 31 days of access. Local prices appear before checkout. AutoPay, when offered, renews monthly.':'Paid memberships are planned. RideNSync is currently free to use.'}</p>
    {enabled&&<Link to="/subscription" className="primary wide">View membership <ArrowRight size={18}/></Link>}</section></>;}

export function RefundPolicy(){return <><PageTitle title="Cancellation and Refund Policy" description="How RideNSync membership payments and cancellations work."/>
  <article className="panel list-stack policy-document"><p>Last updated 21 December 2026 · <Link to="/legal">All legal policies</Link></p><section><h2>Ride cancellation</h2><p>Drivers and passengers should promptly cancel through My rides if their plans change. Booking updates are communicated through the platform. For money exchanged directly between participants, agree any repayment with the other party and contact support if there is a dispute. Mandatory legal remedies remain available.</p></section><section><h2>Monthly membership</h2><p>When paid membership is available, one-time UPI in India costs ₹30 for 31 days. AutoPay, when available, costs ₹30 monthly and requires your authorisation. Ride fares are agreed separately with the driver.</p></section>
  <section><h2>Cancel your subscription</h2><p>You can request cancellation from your membership page or through the payment mandate controls provided by your bank or UPI app. Cancellation stops future renewal charges. Access purchased through the current billing period remains available until that period ends.</p></section>
  <section><h2>Refund requests</h2><p>If a payment is duplicated, charged in error, or your paid membership is unavailable because of a service issue, contact our support team with the payment reference and details. We will review eligible refund requests and communicate the outcome. Refunds approved by RideNSync are returned through the original payment method where supported. Processing time depends on the payment provider and your bank.</p></section>
  <section><h2>Help with a payment</h2><p>Email <a className="text-link" href="mailto:ridensyncofficial@gmail.com">ridensyncofficial@gmail.com</a> with your RideNSync account details and payment reference. Keep your UPI PIN, card details and one-time passwords private.</p></section></article></>;}

export function SampleInvoice(){return <><PageTitle title="Sample invoice" description="Illustrative membership invoice for merchant verification."/>
  <article className="panel list-stack policy-document invoice-document"><img src="/ridensync-wordmark.png" width="180" height="39" alt="RideNSync"/><p><strong>Sample only</strong> · No payment has been collected.</p><p>Invoice reference: SAMPLE-RNS-001<br/>Customer: Sample subscriber<br/>Service period: 1–31 January 2027</p>
    <div className="invoice-line"><strong>Monthly platform membership</strong><span>₹30.00</span></div><div className="invoice-line"><strong>Total</strong><strong>₹30.00</strong></div><p>Questions? ridensyncofficial@gmail.com</p><button className="secondary" onClick={()=>window.print()}>Print sample invoice</button><a className="text-link" href="/sample-invoice.pdf" download>Download PDF sample</a></article></>;}

type CheckoutResponse={razorpay_payment_id:string;razorpay_subscription_id?:string;razorpay_order_id?:string;razorpay_signature:string};
type CheckoutOptions={key:string;subscription_id?:string;order_id?:string;config?:object;name:string;description:string;image:string;theme:{color:string};handler:(response:CheckoutResponse)=>void;modal:{ondismiss:()=>void}};
type CheckoutInstance={open():void;on(event:string,callback:()=>void):void};
type CheckoutConstructor=new(options:CheckoutOptions)=>CheckoutInstance;
const checkoutWindow=window as Window & {Razorpay?:CheckoutConstructor};
let checkoutScript:Promise<void>|undefined;
function loadCheckout(){
  if(checkoutWindow.Razorpay)return Promise.resolve();
  if(!checkoutScript)checkoutScript=new Promise<void>((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://checkout.razorpay.com/v1/checkout.js';script.async=true;
    const timeout=window.setTimeout(()=>{script.remove();checkoutScript=undefined;reject(new Error('Payment checkout could not load. Try again.'));},12000);
    script.onload=()=>{window.clearTimeout(timeout);if(checkoutWindow.Razorpay)resolve();else{script.remove();checkoutScript=undefined;reject(new Error('Payment checkout is unavailable.'));}};
    script.onerror=()=>{window.clearTimeout(timeout);script.remove();checkoutScript=undefined;reject(new Error('Payment checkout could not load. Try again.'));};
    document.head.append(script);
  });
  return checkoutScript;
}

export type MembershipReturn={returnTo:string;returnState?:unknown};
export function MembershipPrompt({next,onClose}:{next:MembershipReturn|null;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const element=dialog.current;if(next&&element&&!element.open)element.showModal();else if(!next&&element?.open)element.close();},[next]);
  return <dialog ref={dialog} className="membership-dialog" aria-labelledby="membership-dialog-title" onClose={onClose} onClick={event=>{if(event.target===event.currentTarget)dialog.current?.close();}}>
    <div className="membership-dialog-body"><button className="membership-close" type="button" aria-label="Close membership offer" onClick={()=>dialog.current?.close()}><X size={22}/></button>
      <div className="membership-dialog-hero"><img src="/ridensync-icon.png" width="58" height="58" alt=""/><span>RideNSync membership</span>
        <h2 id="membership-dialog-title">Help us keep RideNSync running</h2><div className="membership-dialog-price"><strong>31 days</strong><span>one-time pass</span></div><p>Review your local price before payment.</p></div>
      <div className="membership-dialog-content"><p>We built RideNSync to make shared travel easier and more affordable. That small contribution helps us pay for the maps and infrastructure behind every journey, and keeps us improving the service for you.</p>
        <ul className="membership-benefits"><li><CheckCircle/>Request seats and join matching rides</li><li><CheckCircle/>Offer your own journeys</li><li><CheckCircle/>Keep your membership on your terms</li></ul>
        <p className="membership-dialog-note"><ShieldCheck size={18}/> Secure payment through Razorpay. Ride fares are separate.</p>
        <Link className="primary wide membership-cta" to="/subscription" state={next}>Start subscription <ArrowRight size={19}/></Link>
        <button type="button" className="membership-later" onClick={()=>dialog.current?.close()}>Maybe later</button>
      </div></div>
  </dialog>;
}

export function IdentityBadges({member,verified}:{member?:boolean;verified?:boolean}){
  return <span className="identity-badges">{member&&<span className="identity-badge member-badge" role="img" title="Active RideNSync member" aria-label="Active RideNSync member"><Seal aria-hidden="true" size={22} weight="fill"/><Star aria-hidden="true" className="membership-star" size={13} weight="fill"/></span>}{verified&&<span className="identity-badge verified-badge" role="img" title="Verified driver" aria-label="Verified driver"><SealCheck aria-hidden="true" size={21} weight="fill"/></span>}</span>;
}

export function SubscriptionPage({data}:{data:Bootstrap}){
  const user=data.actor;
  const resume=useLocation().state as MembershipReturn|null;
  const client=useQueryClient();
  const status=useQuery({queryKey:['billing-status',user?.id],queryFn:()=>api<BillingStatus>('billing/status'),enabled:!!user&&!!data.managed,initialData:data.billing??undefined,refetchInterval:query=>query.state.data?.subscription&&!['cancelled','completed','expired'].includes(query.state.data.subscription.state)&&!query.state.data.entitled?5000:false});
  const receipts=useQuery({queryKey:['billing-receipts',user?.id],queryFn:()=>api<BillingReceipt[]>('billing/receipts'),enabled:!!user&&!!data.managed});
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState(''),[accepted,setAccepted]=useState(false);
  const quote=useQuery({queryKey:['billing-quote',user?.id],queryFn:()=>api<{currency:string;amount:number}>('billing/quote'),enabled:!!user&&!!data.managed&&!!status.data?.enabled&&!user.owner,retry:false});
  const price=quote.data?money(quote.data.amount,quote.data.currency):undefined;
  const foreign=!!quote.data&&quote.data.currency!=='INR';
  useEffect(()=>{setAccepted(false);},[price]);
  const [method,setMethod]=useState<'upi'|'autopay'>('upi');
  useEffect(()=>{if(status.data?.entitled&&!data.billing?.entitled)void client.invalidateQueries({queryKey:['bootstrap']});},[status.data?.entitled,data.billing?.entitled,client]);
  if(!user)return <Navigate to="/auth?next=%2Fsubscription" replace/>;
  if(!data.managed)return <Pricing/>;
  const billing=status.data;
  const selectedMethod=foreign?'upi':billing?.paymentMode==='both'?method:billing?.paymentMode==='upi'?'upi':'autopay';
  const expiresSoon=!!billing?.paidUntil&&new Date(billing.paidUntil).getTime()<=Date.now()+4*86400000;
  async function update(path:string,payload:unknown={}){
    setBusy(true);setError('');
    try{const next=await api<BillingStatus>('billing/'+path,payload);client.setQueryData(['billing-status',user!.id],next);await client.invalidateQueries({queryKey:['bootstrap']});await receipts.refetch();return next;}
    catch(failure){setError((failure as Error).message);return undefined;}
    finally{setBusy(false);}
  }
  async function start(){
    if(!accepted||!quote.data)return;
    setBusy(true);setError('');setNote('');
    try{
      await loadCheckout();
      const checkout=await api<BillingCheckout>('billing/checkout',{accepted:true,price:quote.data,method:selectedMethod,communityId:null});
      const instance=new checkoutWindow.Razorpay!({key:checkout.keyId,...(checkout.orderId?foreign?{order_id:checkout.orderId,currency:quote.data.currency,amount:quote.data.amount}:{order_id:checkout.orderId,config:{display:{blocks:{upi:{name:'Pay by UPI',instruments:[{method:'upi'}]}},sequence:['block.upi'],preferences:{show_default_blocks:false}}}}:{subscription_id:checkout.subscriptionId}),name:'RideNSync',description:checkout.orderId?'31-day membership':'₹30 monthly membership',
        image:'/ridensync-icon.png',theme:{color:'#17134f'},modal:{ondismiss:()=>{setBusy(false);void status.refetch();}},
        handler:response=>{setNote('Checking your payment with Razorpay…');void update('refresh',response).then(result=>setNote(result?.entitled?'Your membership is active.':'We’re waiting for the confirmed payment. Refresh your payment status in a moment.'));}});
      instance.on('payment.failed',()=>{setError('Payment could not be completed. You can try again.');setBusy(false);});instance.open();
    }catch(failure){setError((failure as Error).message);setBusy(false);}
  }
  const canStart=!!price&&!(foreign&&billing?.paymentMode==="autopay")&&billing?.enabled&&!user.owner&&(selectedMethod==='upi'?(!billing.entitled||expiresSoon):!billing.entitled&&(!billing.subscription||['cancelled','completed','expired'].includes(billing.subscription.state)||(billing.subscription.state==='created'&&!billing.subscription.cancellationRequested)));
  return <><PageTitle title="Your membership" description="Manage your RideNSync subscription and payments."/><section className="panel form-panel membership-card">
    <MembershipDescription price={price??(billing?.enabled?"Local price":"Free")}/>{(quote.isError||(foreign&&billing?.paymentMode==="autopay"))&&<p role="alert">Local checkout unavailable. No payment was taken.</p>}{billing?.entitled&&<p className="membership-active"><CheckCircle size={20}/> {user.owner?'Administrator access':`Active until ${billing.paidUntil?date(billing.paidUntil):'renewal'}`}</p>}
    {!billing?.enabled&&<p>RideNSync is currently free. New subscriptions are unavailable.</p>}
    {billing?.subscription&&<p>Subscription status: {billing.subscription.cancellationRequested?'Cancellation requested':billing.subscription.state}</p>}
    {!foreign&&billing?.enabled&&billing.paymentMode==='both'&&<label>Payment method<select value={method} onChange={event=>{setMethod(event.target.value as 'upi'|'autopay');setAccepted(false);}}><option value="upi">One-time payment · 31 days</option><option value="autopay">AutoPay · monthly</option></select></label>}{canStart&&<><p>{selectedMethod==='upi'?'Pay '+price+' once for 31 days of access. Renew when you are ready.':'Pay ₹30 monthly with automatic renewal.'}</p><small>Your fee is allocated by completed rides in the previous 30 days. General rides and periods without rides are shared equally across approved communities.</small><label className="membership-consent"><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)}/> {selectedMethod==='upi'?'I agree to a one-time '+price+' payment and the cancellation and refund terms.':'I authorise ₹30 monthly renewals and agree to the cancellation and refund terms.'}</label><button className="primary wide" disabled={busy||!accepted} onClick={()=>void start()}><CreditCard size={20}/> {busy?'Opening checkout…':'Continue to secure payment'}</button></>}
    {billing?.enabled&&!billing.subscription&&<button className="secondary" disabled={busy} onClick={()=>void update('refresh')}>Refresh payment status</button>}{billing?.subscription&&<div className="row-actions"><button className="secondary" disabled={busy} onClick={()=>void update('refresh')}>Refresh payment status</button>
      {!billing.subscription.cancellationRequested&&!['cancelled','completed','expired'].includes(billing.subscription.state)&&<button className="secondary" disabled={busy} onClick={()=>{if(window.confirm('Cancel future membership renewals?'))void update('cancel');}}>Cancel renewal</button>}</div>}
    {note&&<p role="status">{note}</p>}<Failure value={error||status.error?.message}/>{resume&&billing?.entitled?<Link className="primary wide" to={resume.returnTo} state={resume.returnState}>Continue to your ride <ArrowRight size={18}/></Link>:<Link className="text-link" to="/">Return to RideNSync</Link>}
  </section>{!!receipts.data?.length&&<section className="panel list-stack section-space"><h2>Payment history</h2>{receipts.data.map(receipt=><Link key={receipt.paymentId} className="ride-row" to={'/subscription/receipt/'+receipt.paymentId}><Receipt size={24}/><div><strong>{money(receipt.amountMinor,receipt.currency)}</strong><p>{date(receipt.paidAt)} · {receipt.refunded?'Refunded':'Paid'}</p></div><ArrowRight size={18}/></Link>)}</section>}</>;
}

export function ReceiptPage({data}:{data:Bootstrap}){
  const {id}=useParams();const query=useQuery({queryKey:['billing-receipts',data.actor?.id],queryFn:()=>api<BillingReceipt[]>('billing/receipts'),enabled:!!data.actor&&!!data.managed});
  if(!data.actor)return <Navigate to="/auth?next=%2Fsubscription" replace/>;
  const item=query.data?.find(receipt=>receipt.paymentId===id);
  return <><PageTitle title="Membership receipt" description="RideNSync platform membership payment."/><section className="panel list-stack policy-document invoice-document"><Failure value={query.error?.message}/>{item?<><strong>Receipt {item.invoiceId}</strong><p>Payment reference: {item.paymentId}<br/>Paid: {date(item.paidAt)}<br/>Membership period: {date(item.periodStart)} to {date(item.periodEnd)}</p><div className="invoice-line"><strong>Monthly membership</strong><strong>{money(item.amountMinor,item.currency)}</strong></div><p>{item.refunded?'Refunded':'Paid'}</p><button className="secondary" onClick={()=>window.print()}>Print receipt</button></>:<p>{query.isPending?'Loading receipt…':'Receipt unavailable.'}</p>}<Link className="text-link" to="/subscription">Back to membership</Link></section></>;
}

export function OwnerAdmin({data}:{data:Bootstrap}){
  const {pathname}=useLocation();
  const client=useQueryClient();const [busy,setBusy]=useState(false),[error,setError]=useState('');
  if(!data.actor)return <Navigate to="/auth?next=%2Fadmin" replace/>;
  if(!data.actor.owner)return <><PageTitle title="Administration" description="This workspace is restricted to RideNSync administrators."/><Link to="/">Return home</Link></>;
  const billing=data.billing;
  async function toggle(){
    setBusy(true);setError('');
    try{await api('billing/availability',{enabled:!billing?.enabled});await client.invalidateQueries();}
    catch(failure){setError((failure as Error).message);}finally{setBusy(false);}
  }
  return <><PageTitle title="Administration" description="Manage RideNSync operations and membership billing."/>
    {pathname!=='/admin'&&<Link className="text-link" to="/admin">← All operations</Link>}
    {pathname==='/admin'&&<div className="community-grid section-space">{[
      ['drivers','Drivers and vehicles','Inspect documents, review screening flags and decide applications.'],
      ['communities','Community administration','Manage members, administrators, elections and payouts.'],
      ['safety','Safety reports','Investigate concerns and manage driver access.'],
      ['trips','Ride operations','Manage meeting points and marketplace access.'],
      ['billing','Subscription payments','Manage payment methods and renewals.'],
      ['email','Messages','Compose email and check delivery capacity.']
    ].map(([path,title,detail],i)=><Link key={path} className="panel ops-card" to={'/admin/'+path}><small>0{i+1}　↗</small><h2>{title}</h2><p>{detail}</p></Link>)}</div>}
    {pathname==='/admin/communities'&&<Directory actor={data.actor.id}/>}
    {pathname==='/admin/billing'&&
    <section className="panel form-panel section-space"><h2>Subscription payments</h2><label>Payment methods<select disabled={busy} value={billing?.paymentMode??'autopay'} onChange={async event=>{setBusy(true);setError('');try{await api('billing/methods',{mode:event.target.value});await client.invalidateQueries();}catch(failure){setError((failure as Error).message);}finally{setBusy(false);}}}><option value="upi">One-time UPI only</option><option value="autopay">AutoPay only</option><option value="both">UPI and AutoPay</option></select></label><p>{billing?.enabled?'Enabled for the marketplace':'Disabled — rides remain free to access'}</p>
      {!billing?.admin?.configured&&<p>Configure the live Razorpay keys and webhook secret to enable billing.</p>}
      <p>When enabled, members need a paid membership to publish or request new rides. Disabling payments stops new checkouts and queues cancellation of existing renewals.</p>
      {!!billing?.admin?.pendingCancellations&&<p role="status">Renewal cancellations pending: {billing.admin.pendingCancellations}</p>}
      <button className="primary" disabled={busy||!billing?.admin?.canManage||(!billing.enabled&&!billing.admin.configured)} onClick={()=>void toggle()}>{billing?.enabled?'Disable payments':'Enable payments'}</button><Failure value={error}/>
    </section>}
    {pathname==='/admin/email'&&<AdminEmail actor={data.actor.id}/>}
    </>;
}
