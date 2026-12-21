import { useState } from 'react';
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
import { AboutUs, ContactUs, OwnerAdmin, Pricing, RefundPolicy, SampleInvoice, SubscriptionPage, ReceiptPage } from './billing.tsx';
import { BrowserAlertControl, resetBrowserAlertPrompt, RideAlerts } from './ride-notifications.tsx';
import { Toaster } from 'sonner';
import { LegalPage, isLegalPage } from './legal.tsx';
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
  if (!data.actor) return <Navigate to="/auth?next=%2Fprofile" replace/>;
  const actorId=data.actor.id;
  return <><PageTitle title="Profile" description="Manage your RideNSync account."/><section className="panel form-panel profile-summary">
    <div className="profile-identity">{data.managed?<ProfilePhoto key={actorId} initial={data.actor.name[0]}/>:<span className="avatar large">{data.actor.name[0]}</span>}<div><h2>{data.actor.name}</h2>
    <p className="inline-info"><ShieldCheck size={18}/>{data.actor.verified ? 'Driver approved' : 'Passenger'}</p></div></div>
    <div className="profile-options">
    {data.mode === 'development' && <Link className="secondary" to="/auth?next=%2Fprofile">Switch demo account</Link>}
    {data.managed && <><Link className="secondary" to="/driver">Driver and vehicle verification</Link><Link className="secondary" to="/driver">Manage driver profile photo</Link></>}
    {data.actor.owner&&<Link className="primary" to="/admin">Administration</Link>}
    {(data.billing?.enabled||data.billing?.subscription)&&<Link className="secondary" to="/subscription">Manage membership</Link>}
    {(data.managed?.canReview || data.managed?.canOperate) && <Link className="secondary" to="/admin/trips">Ride operations</Link>}
    </div><button className="secondary profile-signout" onClick={async () => {
      try { await api('auth/logout', {}); resetBrowserAlertPrompt(actorId); await client.invalidateQueries(); navigate('/'); }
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
function Privacy() {
  return <><PageTitle title="Privacy Policy" description="How RideNSync collects, uses and protects your information."/>
    <article className="panel list-stack policy-document">
      <p>Last updated 21 December 2026 · <Link to="/legal">All legal policies</Link></p>
      <section><h2>Information we use</h2>
        <p>When you sign in with Google through Supabase, RideNSync stores your account identifier, display name and sign-in records, including your acceptance of the current terms and privacy notice. Google handles your Google account credentials.</p>
        <p>We store the journey locations, dates, seat requests, fares, booking status and community memberships needed to connect drivers and passengers. Saved journey drafts belong to your account and can be deleted in the journey planner.</p>
        <p>Drivers submit vehicle details such as make, model, registration number and seat capacity. RideNSync retains those details and any review references and status used to manage driver verification. You may choose to save a phone number for coordinating rides.</p>
      </section>
      <section><h2>Driver documents and profile photo</h2><p>Drivers may upload a driving licence, vehicle registration and a face photo. Masked Aadhaar is optional and its first eight digits must be hidden before submission. By choosing to upload an optional document, you permit its use for the indicated review purpose. Files are encrypted by our application and stored in a private Supabase bucket. Authorised reviewers and the submitting driver can download identity documents. Confirmed passengers on upcoming or active rides may view the submitted face photo, even when review is pending. They cannot view licence, registration or Aadhaar documents. We record document access and retain document metadata for review and accountability.</p><p>You may remove each uploaded file through driver verification or contact support for assistance. Review status reflects the evidence inspected by the reviewer. Do not submit full Aadhaar numbers or unrelated personal details. Masked Aadhaar is subject to the applicable offline verification procedure.</p></section>
      <section><h2>Who can see your information</h2>
        <p>Public ride listings display relevant trip details and the driver's display name. Community-only rides are limited to eligible members. Booking details, private price negotiations and proposed meeting pins are restricted to the people involved in the booking, with limited administrative access for authorised operations and safety staff.</p>
        <p>A saved ride phone number is shared with the driver or confirmed passengers on an upcoming or active ride. You can remove it in Profile to stop future sharing. A person who has already received your number may retain it.</p>
        <p>Safety reports are handled by authorised reviewers. They contain the information you choose to submit and associated booking details where provided.</p>
      </section>
      <section><h2>Location and traffic</h2>
        <p>Device location is used when you request your current position or share live location during a ride. Your browser controls permission. Drivers can stop live sharing at any time. Only the driver and eligible confirmed passengers can see the current shared position.</p>
        <p>Live positions stop being displayed when they are older than 30 seconds. The service removes stale positions and clears the current position when sharing stops or the ride ends. During active sharing, rotating pseudonymous road-speed observations can contribute to traffic estimates. Those observations expire after 30 minutes, and estimates require at least three distinct drivers.</p>
      </section>
      <section><h2>Protecting your data</h2>
        <p>RideNSync uses HTTPS in its hosted service and verified TLS for database connections. Authentication tokens are encrypted on the server using AES-256-GCM. Secure HTTP-only session cookies, request protection and account-level access checks help prevent unauthorised access. Staff review tools are restricted to verified owner Google accounts or authorised staff with multi-factor authentication.</p>
        <p>Account sessions expire after eight hours and signing out revokes the current RideNSync session. Cookies and browser storage also remember your country preference, notification choices, navigation settings and temporary journey selections on your device.</p>
      </section>
      <section><h2>Services we use</h2>
        <p>Google and Supabase help us authenticate accounts, Supabase hosts the database, and Render hosts our service. Geoapify receives address searches and route coordinates to return suggestions and directions. OpenFreeMap or the configured map provider delivers map tiles to your device. When enabled, the Valhalla map-matching service receives road and GPS coordinates to identify travelled road segments. If you open Google Maps for navigation, Google receives the selected start, destination and any waypoints. These providers process information under their own service terms and privacy notices.</p>
        <p>RideNSync records agreed fares and booking status to help drivers and passengers coordinate their rides. Ride fares are arranged directly between drivers and passengers. When paid platform memberships are available, Razorpay processes subscription payments and recurring mandates. RideNSync retains the payment and invoice references, amounts, billing dates and subscription status needed to verify access, provide receipts and resolve payment issues. The payment provider handles card and UPI authorisation details.</p>
      </section>
      <section><h2>Retention and your choices</h2>
        <p>When you search for a route and no matching ride is available, a private ride alert may retain your requested journey, travel date, seat count and sampled route for up to seven days or until the requested travel day ends, whichever comes first. You can view or stop active alerts in Profile. Matching alerts are removed when a corresponding booking is confirmed or completed. Notification history may remain in your inbox. Your browser may also remember recent alert selections to help refill an expired search on the same device, and you can clear that information through browser settings.</p>
        <p>Ride chat is available to the driver and confirmed passengers until the ride ends. Administrators review concerns and privately submitted evidence. Ratings are collected from participants who completed their ride and displayed as aggregate scores.</p><p>Account, ride, booking, consent and safety records may be retained to operate the service, maintain journey history, resolve disputes and meet applicable obligations. Saved drafts and phone numbers can be removed in the app. You can disable device location and browser notifications from your browser settings and manage ride alerts in Profile.</p>
        <p>For requests to access, correct or delete your personal information, withdraw permission, or raise a privacy concern, email <a className="text-link" href="mailto:ridensyncofficial@gmail.com">ridensyncofficial@gmail.com</a>. Include enough information for us to identify your account without sending passwords, verification codes or sensitive documents.</p>
      </section>
    </article></>;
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
    <main className="wrap main" id="main-content">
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
          <Route path="/admin/trips" element={<ManagedOperations data={data}/>}/>
        </>}
        <Route path="/inbox" element={<Activity data={data} inbox/>}/>
        <Route path="/communities" element={<CommunityDirectory data={data}/>}/>
        <Route path="/communities/:id" element={<CommunityDetail data={data}/>}/>
        <Route path="/communities/:id/admin" element={<CommunityDetail data={data} admin/>}/>
        <Route path="/community/create" element={<NewCommunity data={data}/>}/>
        <Route path="/profile" element={<Profile data={data}/>}/>
        <Route path="/admin" element={<OwnerAdmin data={data}/>}/>
        <Route path="/subscription" element={<SubscriptionPage data={data}/>}/>
        <Route path="/subscription/receipt/:id" element={<ReceiptPage data={data}/>}/>
        <Route path="/auth" element={<Auth managed={data.mode !== 'development'}/>}/>
        <Route path="/safety" element={<Safety data={data}/>}/>
        <Route path="/admin/safety" element={<SafetyAdmin data={data}/>}/>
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
