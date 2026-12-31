import { renewalWindow } from '../../../packages/contracts/billing.ts';
import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconContext, EnvelopeSimple, ArrowRight, Car as CarFront, Compass, House as Home, Tray as Inbox, ShieldCheck, User as UserRound, Users as UsersRound } from '@phosphor-icons/react';
import type { Actor } from '../../../packages/contracts/index.ts';
import { policyConsentVersion } from '../../../packages/contracts/policies.ts';
import { api, type Bootstrap } from './api.ts';
import { Finder, OfferRide } from './finder.tsx';
import { CommunityDetail, CommunityDirectory, NewCommunity } from './groups.tsx';
import { Activity, BookingDetail, RideDetail } from './activity.tsx';
import { RoadFinder } from './road.tsx';
import { Safety, SafetyAdmin } from './safety.tsx';
import { DriverVerification, ManagedOperations } from './driver.tsx';
import { RideChat } from './ride-chat.tsx';
import { ManagedRideDetail, ManagedRideForm, ManagedRideList, RideContact, SavedRideAlerts } from './managed-rides.tsx';
import { AccountSecurity } from './security.tsx';
import { Empty, Failure, PageTitle } from './ui.tsx';
import { BrandLoading } from './loading.tsx';
import { AboutUs, ContactUs, IdentityBadges, OwnerAdmin, Pricing, RefundPolicy, SampleInvoice, SubscriptionPage, ReceiptPage } from './billing.tsx';
import type { ManagedVehicle } from '../../../packages/contracts/managed.ts';
import { BrowserAlertControl, RideAlerts } from './ride-notifications.tsx';
import { Toaster, toast } from 'sonner';
import { LegalPage, isLegalPage } from './legal.tsx';
import { Privacy } from './privacy.tsx';
import { PlatformAdminLayout } from './admin-shell.tsx';
import '@fontsource-variable/manrope';
import './design-tokens.css';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10000 } } });
const nav = [
  { path: '/', text: 'Home', icon: Home }, { path: '/my-rides', text: 'My rides', icon: CarFront },
  { path: '/communities', text: 'Communities', icon: UsersRound }, { path: '/inbox', text: 'Inbox', icon: Inbox },
  { path: '/profile', text: 'Profile', icon: UserRound },
];
function BrandMark() { return <img className="brand-mark" src="/ridensync-icon.png" alt="" width="303" height="189"/>; }
function Header({ actor }: { actor: Actor | null }) {
  return <header className="site-header"><div className="wrap header-inner">
    <Link className="brand" to="/"><BrandMark/><img className="brand-wordmark" src="/ridensync-wordmark.png" alt="RideNSync" width="621" height="134"/></Link>
    <nav aria-label="Main navigation">{nav.map(({ path, text, icon: Icon }) => <NavLink key={path} to={path} end={path === '/'}>
      {({isActive})=><><Icon size={24} weight={isActive?"bold":"regular"} aria-hidden="true"/><span>{text}</span></>}</NavLink>)}</nav>
    <div className="header-actions"><a className="contact-link" href="mailto:ridensyncofficial@gmail.com" aria-label="Contact us" title="Contact RideNSync — ridensyncofficial@gmail.com"><EnvelopeSimple size={20}/><span>Contact us</span></a><Link to="/safety" className="safety-link" aria-label="Safety centre"><ShieldCheck size={18}/><span>Safety</span></Link>
      <Link className="session-link" to={actor ? '/profile' : '/auth'}>{actor ? <><span className="avatar">{actor.name[0]}</span><span>{actor.name.split(' ')[0]}</span></> : 'Sign in'}</Link></div>
  </div></header>;
}
function Auth({ managed }: { managed: boolean }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const query = new URLSearchParams(useLocation().search);
  const next = query.get('next');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function login(profile: 'passenger' | 'driver') {
    if (!accepted) return;
    setBusy(true);
    setFailure('');
    try {
      await api('auth/local', { profile, consent: policyConsentVersion });
      await client.invalidateQueries();
      navigate(next && /^\/(?![/\\])/.test(next) ? next : '/my-rides', { replace: true });
    } catch (error) { setFailure((error as Error).message); }
    finally { setBusy(false); }
  }
  const consent = <div className="auth-consent">
    <input id="policy-consent" type="checkbox" name="consent" value={policyConsentVersion} required checked={accepted} onChange={event => setAccepted(event.target.checked)}/>
    <label htmlFor="policy-consent">I agree to the <Link to="/terms" target="_blank" rel="noopener noreferrer">Terms of Service</Link> and acknowledge the <Link to="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</Link>.</label>
  </div>;
  const legalReview=<div className="auth-policy-review"><Link className="text-link" to="/legal" target="_blank" rel="noopener noreferrer">Legal policies</Link>
    <Link className="text-link" to="/driver-rules" target="_blank" rel="noopener noreferrer">Driver rules, licensing and fares</Link></div>;
  return <section className="panel auth-panel"><BrandMark/><h1>{managed ? 'Sign in' : 'Welcome to RideNSync'}</h1>
    {managed ? <>
      <p>Use your Google account to sign in to RideNSync.</p>
      <form className="auth-form" action="/api/v1/auth/google/start" method="get">
        {next && <input type="hidden" name="next" value={next}/>}
        {legalReview}
        {consent}
        <button type="submit" className="primary wide" disabled={!accepted}>Continue with Google <ArrowRight size={17}/></button>
      </form>
      <Failure value={query.get('error') === 'consent' ? 'Accept the terms and acknowledge the privacy policy to continue.' : query.has('error') ? 'Sign-in did not finish. Try again when you’re ready.' : undefined}/>
    </> : <>
      <p>Choose a demo account to try RideNSync locally.</p>
      {legalReview}
      {consent}
      <button className="primary wide" onClick={() => void login('passenger')} disabled={busy || !accepted}>Continue as Aarav <ArrowRight className="end-icon" size={17}/></button>
      <button className="secondary wide" onClick={() => void login('driver')} disabled={busy || !accepted}>Continue as Mira <ArrowRight className="end-icon" size={17}/></button>
      <Failure value={failure}/>
    </>}
  </section>;
}
function Profile({ data }: { data: Bootstrap }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [failure, setFailure] = useState('');
  const vehicle=useQuery({queryKey:['managed-vehicle',data.actor?.id],enabled:!!data.actor&&!!data.managed,queryFn:()=>api<ManagedVehicle|null>('managed/vehicle')});
  if (!data.actor) return <Navigate to="/auth?next=%2Fprofile" replace/>;
  const actorId=data.actor.id;
  const verified=data.managed?vehicle.data?.state==='approved'&&!vehicle.data.driver_suspended&&!!vehicle.data.valid_until&&Date.parse(vehicle.data.valid_until)>Date.now():data.actor.verified;
  return <><PageTitle title="Profile" description="Manage your RideNSync account."/><section className="panel form-panel profile-summary">
    <div className="profile-identity">{data.managed?<ProfilePhoto key={actorId} initial={data.actor.name[0]}/>:<span className="avatar large">{data.actor.name[0]}</span>}<div><h2 className="identity-name">{data.actor.name}<IdentityBadges member={!!data.billing?.paidUntil&&Date.parse(data.billing.paidUntil)>Date.now()} verified={verified}/></h2>
    <p className="inline-info"><ShieldCheck size={18}/>{verified ? 'Driver approved' : 'Passenger'}{data.billing?.paidUntil&&Date.parse(data.billing.paidUntil)>Date.now()?' · Active member':''}</p></div></div>
    <div className="profile-options">
    {data.mode === 'development' && <Link className="secondary" to="/auth?next=%2Fprofile">Switch demo account</Link>}
    {data.managed && <><Link className="secondary" to="/driver">Driver and vehicle verification</Link><Link className="secondary" to="/driver">Manage driver profile photo</Link></>}
    {data.actor.owner&&<Link className="primary" to="/admin" target="_blank" rel="noopener">Administration</Link>}
    {(data.billing?.enabled||data.billing?.subscription)&&<Link className="secondary" to="/subscription">Manage membership</Link>}
    {(data.managed?.canReview || data.managed?.canOperate) && <Link className="secondary" to="/admin/trips">Ride operations</Link>}
    </div><button className="secondary profile-signout" onClick={async () => {
      try { await api('auth/logout', {}); await client.invalidateQueries(); navigate('/'); }
      catch (error) { setFailure((error as Error).message); }
    }}>Sign out</button><Failure value={failure}/>
  </section>{data.managed && <section className="panel form-panel section-space"><h2>Ride notifications</h2><BrowserAlertControl actor={actorId}/></section>}
    {data.managed && <RideContact key={data.actor.id} account={data.actor.id}/>}
    {data.managed && <SavedRideAlerts key={'alerts-'+data.actor.id} account={data.actor.id}/>}
    {data.mode !== 'development' && <AccountSecurity key={data.actor.id} account={data.actor.id}/>}<section className="panel form-panel section-space"><h2>Contact us</h2><Link className="text-link" to="/legal">Legal policies</Link><a className="text-link" href="mailto:ridensyncofficial@gmail.com"><EnvelopeSimple size={20}/>ridensyncofficial@gmail.com</a></section></>;
}
function ProfilePhoto({initial}:{initial:string}) {
  const [loaded,setLoaded]=useState(false);
  return <>{!loaded&&<span className="avatar large">{initial}</span>}<img className="driver-profile-photo" hidden={!loaded}
    alt="Your driver profile photo" width={72} height={72} src="/api/v1/managed/documents/profile-photo"
    onLoad={()=>setLoaded(true)} onError={()=>setLoaded(false)}/></>;
}
function Terms() {
  return <>
    <PageTitle title="Terms of Service" description="Using the RideNSync website and carpool service."/>
    <article className="panel list-stack policy-document">
      <p>Last updated 21 December 2026 · <Link to="/legal">All legal policies</Link></p>
      <section><h2>Journey planning and carpooling</h2>
        <p>You can use RideNSync to look up locations and preview road routes. Map positions, travel times and routes are estimates. Check the actual meeting point and road conditions before travelling.</p>
        <p>When bookings are open, drivers who have submitted vehicle details can offer free rides or set a per-seat price consistent with applicable local requirements. Price offers are private to the passenger and driver and an agreed price is fixed when the booking is confirmed.</p>
      </section>
      <section><h2>Accounts and conduct</h2>
        <p>Use your own account and provide accurate information. Keep access to your account secure. Respect other users, their privacy and their safety. Do not harass, impersonate or mislead people, or use the site for unlawful activity.</p>
        <p>Sign-in requires acceptance of these terms and acknowledgement of the <Link className="text-link" to="/privacy">Privacy Policy</Link>. Location sharing and browser notifications have their own permission controls.</p>
        <p>If paid membership is introduced, the applicable price, renewal frequency and cancellation terms will be displayed before payment authorisation. Access to published ride and booking management remains available for existing journeys.</p>
      </section>
      <section><h2>Driver and passenger responsibilities</h2>
        <p>Drivers must keep their licence, vehicle registration and insurance current, follow applicable road rules and use the vehicle and public meeting points listed for the ride. Read the <Link className="document-link" to="/driver-rules">driver rules, licensing and fares</Link> before offering a journey. Passengers should confirm the driver and vehicle details before getting in. Cancel through your booking if you can no longer travel.</p>
        <p>Live location is optional. Drivers choose when to share it during an active ride, and confirmed passengers can view it while sharing is on.</p>
      </section>
      <section><h2>Platform and community responsibilities</h2><p>RideNSync provides a community-first technology service for coordinating independently planned private journeys. Participants must comply with applicable local transport, traffic, insurance, privacy and consumer law. Community administrators handle membership and invitations and must respect member privacy. Membership and document uploads do not confer a transport licence or establish identity authenticity. The <Link to="/community-guidelines">Community guidelines</Link> and <Link to="/safety-and-verification">Safety and driver verification policy</Link> describe expected conduct.</p><p>Use the service only for lawful journeys and provide accurate information. You retain responsibility for the content you submit and must have permission to share it. You grant permission for RideNSync to store and display that content as necessary for requested platform services. RideNSync branding and software remain protected by applicable intellectual property rights.</p></section>
      <section><h2>Expenses, cancellation and liability</h2><p>Ride expenses are agreed directly between participants; see the <Link to="/travel-expense-policy">Travel expense policy</Link> and <Link to="/cancellation-and-refund-policy">Cancellation and refund policy</Link>. RideNSync is a technology intermediary and does not guarantee transport performance, route accuracy or verification outcomes. Any limitation of liability applies only to the extent allowed by law. Consumer rights and other mandatory statutory protections remain available. For complaints or appeals see <Link to="/grievance">Grievance and support</Link>.</p></section>
      <section><h2>Availability and help</h2>
        <p>Ride features may be paused, and scheduled rides may be cancelled if a meeting point or vehicle is no longer approved. You can check your booking status under <Link to="/my-rides">My rides</Link>.</p>
        <p>For website or account questions, email <a className="text-link" href="mailto:ridensyncofficial@gmail.com">RideNSync support</a>. See our <Link className="text-link" to="/privacy">Privacy page</Link> for information about how the site uses your data.</p>
      </section>
    </article>
  </>;
}
function RenewalNotice({actor,end}:{actor:string;end:string}){
  const navigate=useNavigate();
  useEffect(()=>{
    const key='renewal-day:'+actor;
    const check=()=>{
      if(document.hidden)return;
      const now=new Date();
      const state=renewalWindow(end,+now);
      if(state==='active'||(state==='expired'&&+now-Date.parse(end)>86400000))return;
      const day=now.toDateString()+state;
      try{
        if(localStorage.getItem(key)===day)return;
        localStorage.setItem(key,day);
      }catch{return;}
      toast(state==='expired'?'Membership expired. Renew to book or offer rides.':'Renew by '+new Date(end).toLocaleString()+' to keep booking and offering rides.',
        {id:key,duration:8500,action:{label:'Renew',onClick:()=>navigate('/subscription')}});
    };
    check();
    document.addEventListener('visibilitychange',check);
    const timer=setInterval(check,60000);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[actor,end,navigate]);
  return null;
}
function App() {
  const bootstrap = useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('bootstrap') });
  const data = bootstrap.data;
  const terms = useMatch('/terms');
  const privacy = useMatch('/privacy');
  const pathname=useLocation().pathname.toLowerCase().replace(/\/$/,'');
  const publicPage=terms?<Terms/>:privacy?<Privacy/>:isLegalPage(pathname)?<LegalPage path={pathname}/>:['/about','/about-us'].includes(pathname)?<AboutUs/>:pathname==='/contact-us'?<ContactUs/>:
    ['/pricing','/subscription-pricing'].includes(pathname)?<Pricing enabled={data?.billing?.enabled}/>:
    ['/refund-policy','/cancellation-and-refund-policy'].includes(pathname)?<RefundPolicy/>:pathname==='/sample-invoice'?<SampleInvoice/>:null;
  if (!publicPage && !data && bootstrap.isPending) return <BrandLoading label="Loading RideNSync…" variant="splash"/>;
  return <><a className="skip-link" href="#main-content">Skip to content</a><Header actor={data?.actor || null}/>
    <Toaster position="top-right" closeButton visibleToasts={3} toastOptions={{className:'safar-toast'}}/>
    {data?.actor && data.managed && <RideAlerts key={data.actor.id} actor={data.actor.id}/>}
    <main className="wrap main" id="main-content">{data?.actor&&!data.actor.owner&&data.billing?.enabled&&data.billing.paymentMode!=="autopay"&&data.billing.renewalEnd&&<RenewalNotice actor={data.actor.id} end={data.billing.renewalEnd}/>}
      {publicPage ?? (data ? <Routes>
        <Route path="/" element={data.actor && data.managed?.open ? <ManagedRideForm data={data}/> : <RoadFinder data={data} home/>}/>
        <Route path="/find" element={data.managed ? <ManagedRideForm data={data}/> : <RoadFinder data={data}/>}/>
        <Route path="/journey" element={<RoadFinder data={data}/>}/>
        <Route path="/journey/offer" element={<RoadFinder data={data} offer/>}/>
        <Route path="/offer/new" element={data.managed ? <ManagedRideForm data={data} offer/> : <RoadFinder data={data} offer/>}/>
        {data.mode === 'development' && <>
          <Route path="/demo/find" element={<Finder data={data}/>}/>
          <Route path="/demo/offer" element={<OfferRide data={data}/>}/>
        </>}
        <Route path="/rides/:id" element={<RideDetail data={data}/>}/>
        <Route path="/bookings/:id" element={<BookingDetail data={data}/>}/>
        <Route path="/my-rides" element={data.managed ? <ManagedRideList data={data}/> : <Activity data={data}/>}/>
        {data.managed && <>
          <Route path="/trip/:id" element={<ManagedRideDetail data={data}/>}/>
          <Route path="/trip/:id/chat" element={<RideChat key={pathname} data={data}/>}/>
          <Route path="/driver" element={<DriverVerification data={data}/>}/>
        </>}
        <Route path="/inbox" element={<Activity data={data} inbox/>}/>
        <Route path="/communities" element={<CommunityDirectory data={data}/>}/>
        <Route path="/communities/:id" element={<CommunityDetail data={data}/>}/>
        <Route path="/communities/:id/admin" element={<CommunityDetail key={pathname} data={data} admin/>}/>
        <Route path="/community/create" element={<NewCommunity data={data}/>}/>
        <Route path="/profile" element={<Profile data={data}/>}/>
        <Route element={<PlatformAdminLayout data={data}/> }>
          {["/admin","/admin/email","/admin/billing","/admin/communities"].map(path=><Route key={path} path={path} element={<OwnerAdmin data={data}/>}/>)}
          <Route path="/admin/drivers" element={<ManagedOperations key="drivers" data={data}/>}/>
          {data.managed&&<Route path="/admin/trips" element={<ManagedOperations key="trips" data={data}/>}/>}
          <Route path="/admin/safety" element={<SafetyAdmin data={data}/>}/>
        </Route>
        <Route path="/subscription" element={<SubscriptionPage data={data}/>}/>
        <Route path="/subscription/receipt/:id" element={<ReceiptPage data={data}/>}/>
        <Route path="/auth" element={<Auth managed={data.mode !== 'development'}/>}/>
        <Route path="/safety" element={<Safety data={data}/>}/>
        <Route path="*" element={<Empty title="Page not found" icon={<Compass/>}><Link to="/">Return home</Link></Empty>}/>
      </Routes> : <div className="panel"><Failure value={bootstrap.error?.message}/><button className="secondary" onClick={() => void bootstrap.refetch()}>Try again</button></div>)}
    </main>
    <footer className="wrap site-footer"><span>RideNSync</span>
      <div className="footer-links">{data?.mode === 'development' && <Link to="/demo/find">Booking demo</Link>}
        <Link to="/about-us">About us</Link>{data?.billing?.enabled&&<><Link to="/pricing">Membership</Link><Link to="/cancellation-and-refund-policy">Cancellation and refunds</Link></>}
        <Link to="/contact-us"><EnvelopeSimple size={16} aria-hidden="true"/>Contact us <span>ridensyncofficial@gmail.com</span></Link><Link to="/legal">Legal policies</Link><Link to="/privacy">Privacy Policy</Link><Link to="/terms">Terms of Service</Link><Link to="/safety">Safety centre</Link></div></footer>
  </>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><BrowserRouter><IconContext.Provider value={{size:20,weight:"regular","aria-hidden":true}}><App/></IconContext.Provider></BrowserRouter></QueryClientProvider>);
