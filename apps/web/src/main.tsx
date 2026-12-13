import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, CarFront, CircleHelp, Compass, FlaskConical, Home, Inbox, ShieldCheck, UserRound, UsersRound } from 'lucide-react';
import type { Actor } from '../../../packages/contracts/index.ts';
import { api, type Bootstrap } from './api.ts';
import { Finder, OfferRide } from './finder.tsx';
import { CommunityDetail, CommunityDirectory, NewCommunity } from './groups.tsx';
import { Activity, BookingDetail, RideDetail } from './activity.tsx';
import { Empty, Failure, PageTitle } from './ui.tsx';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10000 } } });
const nav = [
  { path: '/', text: 'Home', icon: Home }, { path: '/my-rides', text: 'My rides', icon: CarFront },
  { path: '/communities', text: 'Communities', icon: UsersRound }, { path: '/inbox', text: 'Inbox', icon: Inbox },
  { path: '/profile', text: 'Profile', icon: UserRound },
];
function Header({ actor }: { actor: Actor | null }) {
  return <header className="site-header"><div className="wrap header-inner">
    <Link className="brand" to="/"><img src="/safar.svg" width="39" height="39" alt=""/><span>Safar<span>Sathi</span></span></Link>
    <nav aria-label="Main navigation">{nav.map(({ path, text, icon: Icon }) => <NavLink key={path} to={path} end={path === '/'}>
      <Icon size={19} aria-hidden="true"/><span>{text}</span></NavLink>)}</nav>
    <div className="header-actions"><Link to="/safety" className="safety-link" aria-label="Safety centre"><ShieldCheck size={18}/><span>Safety</span></Link>
      <Link className="session-link" to={actor ? '/profile' : '/auth'}>{actor ? <><span className="avatar">{actor.name[0]}</span><span>{actor.name.split(' ')[0]}</span></> : 'Sign in'}</Link></div>
  </div></header>;
}
function Auth() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const next = new URLSearchParams(useLocation().search).get('next');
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
  return <section className="panel auth-panel"><img src="/safar.svg" width="52" height="52" alt=""/><h1>Welcome to SafarSathi</h1>
    <p>Choose a fixture profile to try the local marketplace.</p><button className="primary wide" onClick={() => void login('passenger')} disabled={busy}><UserRound size={18}/> Continue as Aarav <ArrowRight className="end-icon" size={17}/></button>
    <button className="secondary wide" onClick={() => void login('driver')} disabled={busy}><CarFront size={18}/> Continue as Mira <ArrowRight className="end-icon" size={17}/></button>
    <div className="notice"><FlaskConical size={17}/> Aarav can request seats. Mira can publish trips and accept requests.</div><Failure value={failure}/></section>;
}
function Profile({ data }: { data: Bootstrap }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [failure, setFailure] = useState('');
  if (!data.actor) return <Navigate to="/auth?next=%2Fprofile" replace/>;
  return <><PageTitle title="Profile" description="Manage your local fixture session."/><section className="panel form-panel">
    <span className="avatar large">{data.actor.name[0]}</span><h2>{data.actor.name}</h2>
    <p className="inline-info"><ShieldCheck size={18}/>{data.actor.verified ? 'Fixture driver approved' : 'Passenger fixture profile'}</p>
    <Link className="secondary" to="/auth?next=%2Fprofile">Switch fixture profile</Link>
    <button className="secondary" onClick={async () => {
      try { await api('auth/logout', {}); await client.invalidateQueries(); navigate('/'); }
      catch (error) { setFailure((error as Error).message); }
    }}>Sign out</button><Failure value={failure}/>
  </section></>;
}
function Safety() {
  return <><PageTitle title="Safety centre" description="Review your ride details before sharing a journey."/>
    <div className="community-grid"><section className="panel"><ShieldCheck size={23}/><h2>Check your booking</h2>
      <p>Compare your pickup details and your assigned driver with the booking.</p><Link className="text-link" to="/my-rides">Open my rides <ArrowRight size={16}/></Link></section>
      <section className="panel"><CircleHelp size={23}/><h2>Local development</h2><p>This workspace uses fictional profiles and routes. Live trip tracking and emergency services are unavailable here.</p></section></div></>;
}
function App() {
  const bootstrap = useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('bootstrap') });
  const data = bootstrap.data;
  return <><a className="skip-link" href="#main-content">Skip to content</a><Header actor={data?.actor || null}/>
    <main className="wrap main" id="main-content">
      {data ? <Routes>
        <Route path="/" element={<Finder data={data} home key="home"/>}/>
        <Route path="/find" element={<Finder data={data} key="find"/>}/>
        <Route path="/offer/new" element={<OfferRide data={data}/>}/>
        <Route path="/rides/:id" element={<RideDetail data={data}/>}/>
        <Route path="/bookings/:id" element={<BookingDetail data={data}/>}/>
        <Route path="/my-rides" element={<Activity data={data}/>}/>
        <Route path="/inbox" element={<Activity data={data} inbox/>}/>
        <Route path="/communities" element={<CommunityDirectory data={data}/>}/>
        <Route path="/communities/:id" element={<CommunityDetail data={data}/>}/>
        <Route path="/communities/:id/admin" element={<CommunityDetail data={data} admin/>}/>
        <Route path="/community/create" element={<NewCommunity data={data}/>}/>
        <Route path="/profile" element={<Profile data={data}/>}/>
        <Route path="/auth" element={<Auth/>}/>
        <Route path="/safety" element={<Safety/>}/>
        <Route path="*" element={<Empty title="Page not found" icon={<Compass/>}><Link to="/">Return home</Link></Empty>}/>
      </Routes> : bootstrap.isPending ? <p role="status">Loading SafarSathi…</p> : <div className="panel"><Failure value={bootstrap.error?.message}/><button className="secondary" onClick={() => void bootstrap.refetch()}>Try again</button></div>}
    </main>
    <footer className="wrap site-footer"><span><FlaskConical size={15}/> Development workspace · fictional rides</span><Link to="/safety">Safety centre <ArrowUpRight size={14}/></Link></footer>
  </>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><BrowserRouter><App/></BrowserRouter></QueryClientProvider>);
