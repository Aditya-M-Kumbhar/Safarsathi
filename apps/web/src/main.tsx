import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconContext, EnvelopeSimple, ArrowRight, Car as CarFront, Compass, House as Home, Tray as Inbox, ShieldCheck, User as UserRound, Users as UsersRound } from '@phosphor-icons/react';
import type { Actor } from '../../../packages/contracts/index.ts';
import { api, type Bootstrap } from './api.ts';
import { Finder, OfferRide } from './finder.tsx';
import { CommunityDetail, CommunityDirectory, NewCommunity } from './groups.tsx';
import { Activity, BookingDetail, RideDetail } from './activity.tsx';
import { RoadFinder } from './road.tsx';
import { Safety, SafetyAdmin } from './safety.tsx';
import { DriverVerification, ManagedOperations } from './driver.tsx';
import { ManagedRideDetail, ManagedRideForm, ManagedRideList, RideContact } from './managed-rides.tsx';
import { AccountSecurity } from './security.tsx';
import { Empty, Failure, PageTitle } from './ui.tsx';
import { BrandLoading } from './loading.tsx';
import { BrowserAlertControl, resetBrowserAlertPrompt, RideAlerts } from './ride-notifications.tsx';
import { Toaster } from 'sonner';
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
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function login(profile: 'passenger' | 'driver') {
    setBusy(true);
    setFailure('');
    try {
      await api('auth/local', { profile });
      await client.invalidateQueries();
      navigate(next && /^\/(?![/\\])/.test(next) ? next : '/my-rides', { replace: true });
    } catch (error) { setFailure((error as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="panel auth-panel"><BrandMark/><h1>{managed ? 'Sign in' : 'Welcome to RideNSync'}</h1>
    {managed ? <>
      <p>Use your Google account to sign in to RideNSync.</p>
      <a className="primary wide" href={'/api/v1/auth/google/start?' + new URLSearchParams(next ? { next } : {})}>
        Continue with Google <ArrowRight size={17}/>
      </a>
      <Link className="text-link" to="/privacy">Privacy</Link>
      <Failure value={query.has('error') ? 'Sign-in did not finish. Try again when you’re ready.' : undefined}/>
    </> : <>
      <p>Choose a demo account to try RideNSync locally.</p>
      <button className="primary wide" onClick={() => void login('passenger')} disabled={busy}>Continue as Aarav <ArrowRight className="end-icon" size={17}/></button>
      <button className="secondary wide" onClick={() => void login('driver')} disabled={busy}>Continue as Mira <ArrowRight className="end-icon" size={17}/></button>
      <Failure value={failure}/>
    </>}
  </section>;
}
function Profile({ data }: { data: Bootstrap }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [failure, setFailure] = useState('');
  if (!data.actor) return <Navigate to="/auth?next=%2Fprofile" replace/>;
  const actorId=data.actor.id;
  return <><PageTitle title="Profile" description="Manage your RideNSync account."/><section className="panel form-panel">
    <span className="avatar large">{data.actor.name[0]}</span><h2>{data.actor.name}</h2>
    <p className="inline-info"><ShieldCheck size={18}/>{data.actor.verified ? 'Driver approved' : 'Passenger'}</p>
    {data.mode === 'development' && <Link className="secondary" to="/auth?next=%2Fprofile">Switch demo account</Link>}
    {data.managed && <Link className="secondary" to="/driver">Driver and vehicle verification</Link>}
    {(data.managed?.canReview || data.managed?.canOperate) && <Link className="secondary" to="/admin/trips">Ride operations</Link>}
    <button className="secondary" onClick={async () => {
      try { await api('auth/logout', {}); resetBrowserAlertPrompt(actorId); await client.invalidateQueries(); navigate('/'); }
      catch (error) { setFailure((error as Error).message); }
    }}>Sign out</button><Failure value={failure}/>
  </section>{data.managed && <section className="panel form-panel section-space"><h2>Ride notifications</h2><BrowserAlertControl actor={actorId}/></section>}
    {data.managed && <RideContact key={data.actor.id} account={data.actor.id}/>}
    {data.mode !== 'development' && <AccountSecurity key={data.actor.id} account={data.actor.id}/>}<section className="panel form-panel section-space"><h2>Contact us</h2><a className="text-link" href="mailto:ridensyncofficial@gmail.com"><EnvelopeSimple size={20}/>ridensyncofficial@gmail.com</a></section></>;
}
function Privacy() {
  return <><PageTitle title="Privacy" description="How RideNSync uses information in this environment."/>
    <div className="panel list-stack"><h2>Account and route information</h2><p>Google sign-in is handled through Supabase.
      RideNSync keeps a session cookie and stores your account identifier and display name.</p>
      <p>When you look up an address or preview a route, the places you enter are sent to Geoapify. Map tiles are served by the map provider.</p>
      <p>Saving a journey draft stores the selected locations, departure and seats in your account. You can remove it from the journey planner.</p>
      <p>If you choose to save a ride phone number, RideNSync shows it to the driver or confirmed passengers on your upcoming or active ride. You can update or remove it from your profile.</p>
      <p>If you request a seat using a route match, the suggested pickup and drop-off pins are stored with your booking and shown to you and your driver.</p>
      <p>During active location sharing, recent driver GPS observations may produce aggregated road-speed estimates. The traffic system keeps rotating pseudonymous road-speed observations for up to 30 minutes and displays estimates only when at least three drivers have contributed.</p>
      <p>You can end your session from your profile.</p></div></>;
}
function Terms() {
  return <>
    <PageTitle title="Terms of Service" description="Using the RideNSync website and carpool service."/>
    <article className="panel list-stack">
      <section><h2>Journey planning and carpooling</h2>
        <p>You can use RideNSync to look up locations and preview road routes. Map positions, travel times and routes are estimates. Check the actual meeting point and road conditions before travelling.</p>
        <p>When bookings are open, drivers who have submitted vehicle details can offer free rides or set a per-seat price consistent with applicable local requirements. Price offers are private to the passenger and driver and an agreed price is fixed when the booking is confirmed.</p>
      </section>
      <section><h2>Accounts and conduct</h2>
        <p>Use your own account and provide accurate information. Keep access to your account secure. Respect other users, their privacy and their safety. Do not harass, impersonate or mislead people, or use the site for unlawful activity.</p>
      </section>
      <section><h2>Driver and passenger responsibilities</h2>
        <p>Drivers must keep their licence, vehicle registration and insurance current, follow applicable road rules and use the vehicle and public meeting points listed for the ride. Passengers should confirm the driver and vehicle details before getting in. Cancel through your booking if you can no longer travel.</p>
        <p>Live location is optional. Drivers choose when to share it during an active ride, and confirmed passengers can view it while sharing is on.</p>
      </section>
      <section><h2>Availability and help</h2>
        <p>Ride features may be paused, and scheduled rides may be cancelled if a meeting point or vehicle is no longer approved. You can check your booking status under <Link to="/my-rides">My rides</Link>.</p>
        <p>For website or account questions, email <a className="text-link" href="mailto:ridensyncofficial@gmail.com">RideNSync support</a>. See our <Link className="text-link" to="/privacy">Privacy page</Link> for information about how the site uses your data.</p>
      </section>
    </article>
  </>;
}
function App() {
  const bootstrap = useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('bootstrap') });
  const data = bootstrap.data;
  const terms = useMatch('/terms');
  if (!terms && !data && bootstrap.isPending) return <BrandLoading label="Loading RideNSync…" variant="splash"/>;
  return <><a className="skip-link" href="#main-content">Skip to content</a><Header actor={data?.actor || null}/>
    <Toaster position="top-right" closeButton visibleToasts={3} toastOptions={{className:'safar-toast'}}/>
    {data?.actor && data.managed && <RideAlerts key={data.actor.id} actor={data.actor.id}/>}
    <main className="wrap main" id="main-content">
      {terms ? <Terms/> : data ? <Routes>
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
          <Route path="/driver" element={<DriverVerification data={data}/>}/>
          <Route path="/admin/trips" element={<ManagedOperations data={data}/>}/>
        </>}
        <Route path="/inbox" element={<Activity data={data} inbox/>}/>
        <Route path="/communities" element={<CommunityDirectory data={data}/>}/>
        <Route path="/communities/:id" element={<CommunityDetail data={data}/>}/>
        <Route path="/communities/:id/admin" element={<CommunityDetail data={data} admin/>}/>
        <Route path="/community/create" element={<NewCommunity data={data}/>}/>
        <Route path="/profile" element={<Profile data={data}/>}/>
        <Route path="/auth" element={<Auth managed={data.mode !== 'development'}/>}/>
        <Route path="/safety" element={<Safety data={data}/>}/>
        <Route path="/admin/safety" element={<SafetyAdmin data={data}/>}/>
        <Route path="/privacy" element={<Privacy/>}/>
        <Route path="*" element={<Empty title="Page not found" icon={<Compass/>}><Link to="/">Return home</Link></Empty>}/>
      </Routes> : <div className="panel"><Failure value={bootstrap.error?.message}/><button className="secondary" onClick={() => void bootstrap.refetch()}>Try again</button></div>}
    </main>
    <footer className="wrap site-footer"><span>RideNSync</span>
      <div className="footer-links">{data?.mode === 'development' && <Link to="/demo/find">Booking demo</Link>}
        <a href="mailto:ridensyncofficial@gmail.com"><EnvelopeSimple size={16} aria-hidden="true"/>Contact us <span>ridensyncofficial@gmail.com</span></a><Link to="/privacy">Privacy</Link><Link to="/terms">Terms of Service</Link><Link to="/safety">Safety centre</Link></div></footer>
  </>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><BrowserRouter><IconContext.Provider value={{size:20,weight:"regular","aria-hidden":true}}><App/></IconContext.Provider></BrowserRouter></QueryClientProvider>);
