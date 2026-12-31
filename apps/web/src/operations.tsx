import {useState, type ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {ArrowLeft,ArrowRight} from '@phosphor-icons/react';
import {api} from './api.ts';
import {Failure} from './ui.tsx';
import './operations.css';

const inr = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
export const money=(n:number)=>inr.format(n/100);
export function net(n:number,bps:number|null){
  return bps==null?'Tax rate pending':money(n-Math.round(n*bps/10000));
}
export function AdminList<T>({items,render,empty}:{items:readonly T[];render:(item:T)=>ReactNode;empty?:string}){
  const [page,setPage]=useState(0);
  const pageSize=25;
  const pages=Math.ceil(items.length/pageSize);
  const current=Math.min(page,Math.max(0,pages-1));
  const start=current*pageSize;
  if(!items.length)return empty?<p className="admin-empty">{empty}</p>:null;
  return <>{items.slice(start,start+pageSize).map(render)}{pages>1&&<div className="admin-pagination">
    <span role="status">{start+1}–{Math.min(start+pageSize,items.length)} of {items.length}</span>
    <div><button type="button" className="secondary" aria-label="Previous page" disabled={!current} onClick={()=>setPage(current-1)}><ArrowLeft size={17}/></button>
    <button type="button" className="secondary" aria-label="Next page" disabled={current+1>=pages} onClick={()=>setPage(current+1)}><ArrowRight size={17}/></button></div>
  </div>}</>;
}
type Group={requests:number;id:string;name:string;admin:string|null;pending:number;members:number;revenue:number;deduction_bps:number|null};
export function Directory({actor}:{actor:string}){
  const [search,setSearch]=useState('');
  const q=useQuery({queryKey:['operations-directory',actor],queryFn:({signal})=>api<Group[]>('admin/communities',undefined,undefined,signal)});
  const groups=q.data?.filter(g=>(g.name+' '+(g.admin??'')).toLowerCase().includes(search.toLowerCase().trim()));
  return <section className="panel form-panel admin-records"><h2>Community directory</h2>
    <label>Find a community or administrator<input type="search" placeholder="Search by name" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    <Failure value={q.error?.message}/>{q.isError&&<button className="secondary" onClick={()=>void q.refetch()}>Retry directory</button>}{q.isPending&&<p role="status">Loading communities…</p>}
    {groups&&<small>Current month · India time · Estimated share before adjustments for changes of administrator</small>}
    <AdminList key={search} items={groups??[]} empty={groups?'No matching communities.':undefined} render={g=><Link className="ops-line" key={g.id} to={'/communities/'+g.id+'/admin'}>
      <span><strong>{g.name}</strong><small>{g.admin||'Unassigned'} · {g.members} members{g.requests>0&&' · Election requests: '+g.requests}</small>{g.pending>0&&<span className="admin-count">{g.pending} pending</span>}</span>
      <span><small>Revenue</small>{money(g.revenue)}</span><span><small>10% gross</small>{money(Math.floor(g.revenue/10))}</span>
      <span><small>Estimated net</small>{net(Math.floor(g.revenue/10),g.deduction_bps)}</span></Link>}/></section>;
}

function BankDetails({group,member,viewer}:{group:string;member:string;viewer:string}){
  const q=useQuery({queryKey:['bank',viewer,group,member],gcTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false,
    queryFn:({signal})=>api<{account:string;ifsc:string}>('admin/communities/'+group+'/bank/'+member,undefined,undefined,signal)});
  return <><Failure value={q.error?.message}/>{q.isPending&&<p role="status">Opening…</p>}{q.data&&<p>Account {q.data.account} · IFSC {q.data.ifsc}</p>}</>;
}
export function Bank({group,member,viewer}:{group:string;member:string;viewer:string}){
  const [open,toggle]=useState(false);
  return <div><button className="secondary" aria-expanded={open} onClick={()=>toggle(!open)}>{open?'Hide details':'Show payout details'}</button>
    {open&&<BankDetails group={group} member={member} viewer={viewer}/>}</div>;
}
function ProofDetails({group,member,viewer}:{group:string;member:string;viewer:string}){
  const q=useQuery({queryKey:['proof',viewer,group,member],gcTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false,
    queryFn:({signal})=>api<{code:string;image:string}>('communities/'+group+'/proofs/'+member,undefined,undefined,signal)});
  return <><Failure value={q.error?.message}/>{q.isPending&&<p role="status">Opening…</p>}{q.data?.code&&<p>{q.data.code}</p>}{q.data?.image&&<img className="admin-proof" src={q.data.image} alt="Community membership proof"/>}</>;
}
export function Proof({group,member,viewer}:{group:string;member:string;viewer:string}){
  const [open,toggle]=useState(false);
  return <div><button className="secondary" aria-expanded={open} onClick={()=>toggle(!open)}>{open?'Hide proof':'Review proof'}</button>
    {open&&<ProofDetails group={group} member={member} viewer={viewer}/>}</div>;
}
export function Application({submit,busy}:{submit:(proof:{code:string;image:string})=>void;busy:boolean}){
  const [error,setError]=useState('');
  return <form className="form-panel" onSubmit={e=>{
    e.preventDefault();setError('');
    const form=new FormData(e.currentTarget),file=form.get('image'),code=String(form.get('code')).trim();
    if(file instanceof File&&file.size){
      if(file.size>512000||!['image/jpeg','image/png'].includes(file.type))return setError('Use a PNG or JPEG up to 500 KB.');
      const reader=new FileReader();
      reader.onerror=()=>setError('Unable to open image.');
      reader.onload=()=>submit({code,image:String(reader.result)});
      reader.readAsDataURL(file);
    }else if(code)submit({code,image:''});
    else setError('Enter a code or attach a proof image.');
  }}><label>Employee, student or resident code<input name="code" maxLength={100}/></label>
  <label>Or attach a community ID or residency letter<input name="image" type="file" accept="image/png,image/jpeg"/></label>
  <small>JPEG or PNG up to 500 KB. Cover unrelated details. Avoid Aadhaar and bank documents. Community reviewers and platform owners can review this proof while your membership exists.</small>
  <Failure value={error}/><button className="primary" disabled={busy}>Request membership</button></form>;
}
