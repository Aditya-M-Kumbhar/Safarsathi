import {Application,Proof,AdminList} from './operations.tsx';
import { AdminShell, communitySections } from './admin-shell.tsx';
import { CommunityRules, CommunityWorkspace } from './community-workspace.tsx';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, Compass, House as Home, Users as UsersRound } from '@phosphor-icons/react';
import type { Membership } from '../../../packages/contracts/index.ts';
import { api, type Bootstrap } from './api.ts';
import { Empty, Failure, formatDate, PageTitle, useCommand } from './ui.tsx';

export function CommunityCard({ group }: { group: Membership }) {
  const Icon = group.category === 'Workplace' ? Compass : group.category === 'Campus' ? UsersRound : Home;
  return <Link className="community-card" to={'/communities/' + group.id}><span className={`tile-icon ${group.category.toLowerCase()}`}><Icon size={22}/></span>
    <span><small>{group.status === 'approved' ? 'Joined' : group.status === 'pending' ? 'Request pending' : group.category}</small><strong>{group.name}</strong><span className="community-description">{group.description}</span></span>
    <ArrowUpRight className="card-arrow" size={17}/></Link>;
}

export function CommunityDirectory({ data }: { data: Bootstrap }) {
  const [filter, setFilter] = useState('');
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState('');
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(false);
  const cmd = useCommand();
  const navigate = useNavigate();
  const groups = data.communities.filter(group => (group.name + ' ' + group.category).toLowerCase().includes(filter.trim().toLowerCase()));
  async function check(event: FormEvent) {
    event.preventDefault();
    if (!data.actor) { navigate('/auth?next=%2Fcommunities'); return; }
    setFailure('');
    setPreview('');
    setLoading(true);
    try { const result = await api<{ name: string }>('invites/preview', { code }); setPreview(result.name); }
    catch (error) { setFailure((error as Error).message); }
    finally { setLoading(false); }
  }
  return <><PageTitle title="Communities" description="Discover groups that share your everyday routes." action={<Link className="primary" to="/community/create">Create community <ArrowRight size={17}/></Link>}/>
    <label className="filter">Search communities<input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Name or category"/></label>
    {groups.length ? <div className="community-grid">{groups.map(group => <CommunityCard key={group.id} group={group}/>)}</div>
      : <Empty icon={<UsersRound/>} title="No communities found">Try another name or category.</Empty>}
    <form className="panel form-panel section-space" onSubmit={check}><h2>Have an invitation?</h2><label>Invitation code<input value={code} required onChange={event => { setCode(event.target.value); setPreview(''); }}/></label>
      <button className="secondary" disabled={loading}>Preview invitation</button>
      {preview && <div className="review"><p>Join {preview}?</p><CommunityRules/><button type="button" className="primary" disabled={cmd.busy} onClick={async () => {
        const result = await cmd.run<{ id: string }>('invite/redeem', { code });
        if (result) navigate('/communities/' + result.id);
      }}>Confirm joining</button></div>}<Failure value={failure || cmd.failure}/>
    </form></>;
}
export function CommunityDetail({ data, admin = false }: { data: Bootstrap; admin?: boolean }) {
  const { id } = useParams();
  const [params]=useSearchParams();
  const [search,setSearch]=useState('');
  const group = data.communities.find(value => value.id === id);
  const approved = group?.status === 'approved';
  const owner = approved && group?.role === 'owner';
  const canInvite = owner || (approved && group?.role === 'administrator');
  const canReview = !!data.actor?.owner || canInvite || (approved && group?.role === 'moderator');
  const sections = communitySections.filter(({key}) => key === 'members' || (key === 'invitations' ? canInvite :
    !!data.managed && (approved || data.actor?.owner) && (key !== 'earnings' || owner || data.actor?.owner)));
  const section = sections.find(({key}) => key === params.get('section'))?.key ?? 'members';
  const members = useQuery({ queryKey: ['members', data.actor?.id, id], enabled: (admin || !!data.actor?.owner) && canReview && !!group, queryFn: ({signal}) => api<{ id: string; name: string; role: string; status: string; proof?:boolean }[]>(`communities/${id}/members`,undefined,undefined,signal) });
  const invitations = useQuery({ queryKey: ['invites', data.actor?.id, id], enabled: admin && section === 'invitations' && canInvite,
    queryFn: () => api<{ id: string; expires: string; remaining: number; revoked: boolean }[]>(`communities/${id}/invites`) });
  const cmd = useCommand();
  const [invite, setInvite] = useState('');
  const [uses, setUses] = useState(1);
  if (admin && !data.actor && group) return <Navigate to={'/auth?next='+encodeURIComponent(`/communities/${id}/admin${params.size?'?'+params:''}`)} replace/>;
  if (!group || (admin && !canReview)) return <Empty title="Community unavailable" icon={<UsersRound/>}>Return to the community directory to browse groups.</Empty>;
  const pending = members.data?.filter(m => m.status === 'pending') ?? [];
  const approvedMembers = members.data?.filter(m => m.status === 'approved') ?? [];
  const suspended = members.data?.filter(m => m.status === 'suspended') ?? [];
  const content = <>
    {!admin&&<><Link className="text-link" to="/communities"><ArrowLeft size={17}/> All communities</Link><PageTitle title={group.name} description={group.description}/></>}
    {admin ? <div className="list-stack">{section==='members'&&<><section className="panel"><h2>Membership requests</h2>
      {members.isPending && <p role="status">Loading members…</p>}
      {members.data && !pending.length && <p>No pending requests.</p>}
      <AdminList items={pending} render={member => <div className="membership-row" key={member.id}><div><strong>{member.name}</strong>{member.proof&&id&&data.actor?<Proof group={id} member={member.id} viewer={data.actor.id}/>:<small> · No proof attached</small>}</div>
        {(data.actor?.owner||canInvite || group.role==='moderator')&&<div className="row-actions"><button className="primary" disabled={cmd.busy} onClick={() => void cmd.run('community/approve', { id, member: member.id })}>Approve</button>
          <button className="secondary" disabled={cmd.busy} onClick={() => void cmd.run('community/reject', { id, member: member.id })}>Decline</button></div>}</div>}/>
      </section><section className="panel form-panel admin-records"><h2>Approved members</h2><label>Find a member<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search by name"/></label>
      <AdminList key={search} items={approvedMembers.filter(member => member.name.toLowerCase().includes(search.trim().toLowerCase()))} empty={members.data?'No matching members.':undefined} render={member => <div className="membership-row" key={member.id}>
        <span>{member.name} · {member.role}</span>
        {member.proof&&id&&data.actor&&<Proof group={id} member={member.id} viewer={data.actor.id}/>}
        {data.actor?.owner&&!owner&&member.role!=='owner'&&<button className="secondary" disabled={cmd.busy} onClick={()=>{if(window.confirm('Remove community access for '+member.name+'?'))void cmd.run('community/suspend',{id,member:member.id});}}>Remove access</button>}
        {owner && member.role !== 'owner' && <div className="row-actions">
          <label>Change role <select aria-label={'Role for ' + member.name} value={member.role} disabled={cmd.busy}
            onChange={event => void cmd.run('community/role', { id, member: member.id, role: event.target.value })}>
            <option value="member">Member</option><option value="moderator">Moderator</option><option value="administrator">Administrator</option>
          </select></label>
          <button className="secondary" disabled={cmd.busy} onClick={() => {
            if (window.confirm('Suspend community access for ' + member.name + '?')) void cmd.run('community/suspend', { id, member: member.id });
          }}>Suspend</button>
          <button className="secondary" disabled={cmd.busy || (data.mode !== 'development' && !data.actor?.owner && data.actor?.assurance !== 'aal2')} onClick={() => {
            if (window.confirm('Transfer ownership to ' + member.name + '?')) void cmd.run('community/transfer-owner', { id, member: member.id });
          }}>Transfer ownership</button>
        </div>}
      </div>}/>
      {owner && data.mode !== 'development' && !data.actor?.owner && data.actor?.assurance !== 'aal2' &&
        <p><Link className="text-link" to="/profile">Verify your authenticator to transfer ownership</Link></p>}
      </section>{(owner||data.actor?.owner) && suspended.length > 0 && <section className="panel">
        <h2>Suspended members</h2><AdminList items={suspended} render={member =>
          <div className="membership-row" key={member.id}><span>{member.name}</span>
            {(owner||data.actor?.owner)&&<button className="secondary" disabled={cmd.busy} onClick={() => void cmd.run('community/restore', { id, member: member.id })}>Restore access</button>}
          </div>}/>
      </section>}
    </>}{section==='invitations'&&canInvite && <><section className="panel form-panel"><h2>Invite someone</h2><label>Maximum uses<input type="number" min="1" max="20" value={uses} onChange={event => setUses(Number(event.target.value))}/></label>
      <button className="primary" disabled={cmd.busy || uses < 1 || uses > 20 || !Number.isInteger(uses)} onClick={async () => {
        const result = await cmd.run<{ code: string }>('community/invite', { id, uses }); if (result) setInvite(result.code);
      }}>Create invitation</button>{invite && <p className="notice">Copy this code to share it. It expires in 7 days. <strong>{invite}</strong></p>}</section>
      <section className="panel"><h2>Issued invitations</h2><Failure value={invitations.error?.message}/>
        {!invitations.data?.length && <p>{invitations.isFetching ? 'Loading invitations…' : 'No invitations issued.'}</p>}
        {invitations.data?.map(item => <div className="membership-row" key={item.id}>
          <span>{item.revoked ? 'Revoked' : `${item.remaining} uses left · Expires ${formatDate(item.expires)}`}</span>
          {!item.revoked && new Date(item.expires).getTime() > Date.now() && <button className="secondary" disabled={cmd.busy}
            onClick={() => void cmd.run('invite/revoke', { id: item.id })}>Revoke</button>}
        </div>)}
      </section></>}
    </div> : <section className="panel"><h2>Membership</h2>{!approved&&<CommunityRules/>}
      {canReview ? <Link className="primary" to={`/communities/${id}/admin`}>Manage community <ArrowRight size={16}/></Link>
        : group.status === 'approved' ? <p className="inline-info"><Check size={17}/> Approved member</p>
        : group.status === 'pending' ? <p className="notice">Your membership request is pending.</p>
        : group.status === 'suspended' ? <p className="notice">Your access to this community is suspended.</p>
        : data.managed&&data.actor?<Application key={id} busy={cmd.busy} submit={proof=>void cmd.run('community/join',{id,proof})}/>: data.actor ? <button className="primary" disabled={cmd.busy} onClick={() => void cmd.run('community/join', { id })}>Request membership</button>
        : <Link className="primary" to={`/auth?next=${encodeURIComponent('/communities/' + id)}`}>Sign in to join</Link>}
      {approved && !owner && <div className="section-space"><button className="secondary" disabled={cmd.busy} onClick={() => {
        if (window.confirm('Leave this community?')) void cmd.run('community/leave', { id });
      }}>Leave community</button></div>}
    </section>}{data.managed&&data.actor&&id&&(approved||data.actor.owner)&&<CommunityWorkspace key={id} section={admin?section:'public'} id={id} actor={data.actor.id} owner={!!owner} platform={!!data.actor.owner} members={members.data}/>}</>;
  if (!admin || !data.actor) return <>{content}<Failure value={cmd.failure}/></>;
  return <AdminShell workspace="Community administration" actor={data.actor.name} back={`/communities/${id}`} backLabel="Back to community"
    navigation={sections.map(({key,label,Icon}) => <Link key={key} aria-current={section===key?'page':undefined} to={key==='members'?`/communities/${id}/admin`:'?section='+key}><Icon size={19}/>{label}</Link>)}>
    {data.actor.owner&&<Link className="text-link admin-breadcrumb" to="/admin/communities"><ArrowLeft size={16}/> Platform communities</Link>}
    <PageTitle title={group.name} description={group.description}/>
    <Failure value={cmd.failure||members.error?.message}/>
    {members.isError&&<button className="secondary" onClick={()=>void members.refetch()}>Retry members</button>}
    {section==='members'&&<div className="ops-metrics">{[
      ['Pending requests',pending.length],['Approved members',approvedMembers.length],['Suspended',suspended.length],
    ].map(([label,count])=><span key={label}>{members.data?count:'—'}<small>{label}</small></span>)}</div>}
    {content}
  </AdminShell>;
}
export function NewCommunity({ data }: { data: Bootstrap }) {
  const cmd = useCommand();
  const navigate = useNavigate();
  if (!data.actor) return <Navigate to="/auth?next=%2Fcommunity%2Fcreate" replace/>;
  return <><PageTitle title="Create a community" description="Start a shared commute group."/><form className="panel form-panel" onSubmit={async event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const outcome = await cmd.run<{ id: string }>('community/create', fields);
    if (outcome) navigate('/communities/' + outcome.id);
  }}><label>Community name<input required name="name" minLength={3} maxLength={70}/></label>
    <label>Category<select name="category"><option>Campus</option><option>Workplace</option><option>Neighbourhood</option></select></label>
    <label>Description<textarea required name="description" minLength={10} maxLength={400} rows={4}/></label>
    <CommunityRules admin/><label className="membership-consent"><input type="checkbox" required/>I understand the community responsibilities.</label><button className="primary" disabled={cmd.busy}>Create community <ArrowRight size={17}/></button><Failure value={cmd.failure}/>
  </form></>;
}
