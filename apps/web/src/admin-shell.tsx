import type { ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, Car, ChatsCircle, EnvelopeSimple, Gauge, IdentificationCard, Receipt, ShieldCheck, Ticket, Users, UsersThree, ListChecks, Wallet } from '@phosphor-icons/react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import type { Bootstrap } from './api.ts';
import './operations.css';

const platformItems = [
  { key: 'overview', to: '/admin', label: 'Overview', Icon: Gauge },
  { key: 'drivers', to: '/admin/drivers', label: 'Driver directory', Icon: IdentificationCard, detail: 'Review applications, documents and screening results.' },
  { key: 'communities', to: '/admin/communities', label: 'Communities', Icon: UsersThree, detail: 'Find communities, membership queues and payouts.' },
  { key: 'safety', to: '/admin/safety', label: 'Safety reports', Icon: ShieldCheck, detail: 'Review concerns and manage driver access.' },
  { key: 'trips', to: '/admin/trips', label: 'Ride operations', Icon: Car, detail: 'Manage meeting points and marketplace access.' },
  { key: 'billing', to: '/admin/billing', label: 'Billing', Icon: Receipt, detail: 'Configure subscription payments and renewals.' },
  { key: 'email', to: '/admin/email', label: 'Messages', Icon: EnvelopeSimple, detail: 'Compose email and check delivery capacity.' },
];

export const communitySections = [
  { key: 'members', label: 'Members', Icon: Users },
  { key: 'invitations', label: 'Invitations', Icon: Ticket },
  { key: 'conversation', label: 'Conversation', Icon: ChatsCircle },
  { key: 'elections', label: 'Elections', Icon: ListChecks },
  { key: 'earnings', label: 'Earnings', Icon: Wallet },
];

export function AdminShell({ workspace, actor, back, backLabel, navigation, children }: {
  workspace: string; actor: string; back: string; backLabel: string; navigation: ReactNode; children: ReactNode;
}) {
  return <div className="admin-shell">
    <aside className="admin-rail">
      <div className="admin-brand"><img src="/ridensync-icon.png" alt="" width="303" height="189"/><span>RideNSync<small>{workspace}</small></span></div>
      <Link className="admin-mobile-profile" to="/profile" aria-label={`${actor}, open profile`}><span className="admin-avatar" aria-hidden="true">{actor.slice(0, 1)}</span></Link>
      <nav className="admin-nav" aria-label={workspace}>{navigation}</nav>
      <Link className="admin-exit" to={back}><ArrowLeft size={17}/>{backLabel}</Link>
    </aside>
    <div className="admin-body">
      <div className="admin-topbar"><span>{workspace}</span><Link to="/profile"><span className="admin-avatar" aria-hidden="true">{actor.slice(0, 1)}</span>{actor}</Link></div>
      <div className="admin-content" id="admin-content">{children}</div>
    </div>
  </div>;
}

export function PlatformAdminLayout({ data }: { data: Bootstrap }) {
  const pathname = useLocation().pathname.toLowerCase().replace(/\/$/, '');
  const items = data.actor?.owner ? platformItems : platformItems.filter(({key}) =>
    (key === 'drivers' && data.managed?.canReview) || (key === 'trips' && data.managed?.canOperate) || (key === 'safety' && (data.support.canReview || data.support.canConfigure)));
  if (!data.actor || !items.some(item => item.to === pathname)) return <Outlet/>;
  return <AdminShell workspace="Platform administration" actor={data.actor.name} back="/" backLabel="Back to RideNSync"
    navigation={items.map(({key, to, label, Icon}) => <Link key={key} to={to} aria-current={pathname===to?'page':undefined}><Icon size={19}/>{label}</Link>)}><Outlet/></AdminShell>;
}

export function PlatformOverview({ data }: { data: Bootstrap }) {
  const services = [
    { label: 'Ride marketplace', open: data.managed?.open, to: '/admin/trips' },
    { label: 'Safety intake', open: data.support.open, to: '/admin/safety' },
    { label: 'Membership payments', open: data.billing?.enabled, to: '/admin/billing' },
  ];
  return <>
    <div className="admin-overview-heading"><div><h1>Operations overview</h1><p>Manage rides, community access and platform services.</p></div><ShieldCheck aria-hidden="true" className="admin-overview-icon"/></div>
    <section className="admin-statuses" aria-label="Service availability">
      {services.map(({label, open, to}) => <Link key={label} to={to}><span>{label}</span><strong className="admin-status" data-open={open === true}>{open == null ? 'Unavailable' : open ? 'Open' : 'Closed'}</strong></Link>)}
    </section>
    <section className="admin-workspaces"><h2>Workspaces</h2><div className="admin-workspace-grid">
      {platformItems.filter(item => item.detail).map(({key, to, label, detail, Icon}) => <Link key={key} to={to} aria-label={label}>
        <span className="admin-workspace-icon"><Icon size={22}/></span><span><strong>{label}</strong><small>{detail}</small></span><ArrowUpRight size={17}/>
      </Link>)}
    </div></section>
  </>;
}
