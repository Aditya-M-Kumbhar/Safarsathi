import {useState} from 'react';
import {Link} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {api} from './api.ts';
import {Failure} from './ui.tsx';
import './operations.css';

export const money=(n:number)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(n/100);
export function net(n:number,bps:number|null){
  return bps==null?'Tax rate pending':money(n-Math.round(n*bps/10000));
}
type Group={requests:number;id:string;name:string;admin:string;pending:number;members:number;revenue:number;deduction_bps:number|null};
export function Directory({actor}:{actor:string}){
  const [search,setSearch]=useState('');
  const q=useQuery({queryKey:['operations-directory',actor],queryFn:()=>api<Group[]>('admin/communities')});
  const groups=q.data?.filter(g=>(g.name+' '+g.admin).toLowerCase().includes(search.toLowerCase().trim()));
  return <section className="panel form-panel"><h2>Community administration</h2>
    <label>Find a community or administrator<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    <Failure value={q.error?.message}/>{q.isPending&&'Loading communities…'}
    <small>Current month · India time · Estimated share before adjustments for changes of administrator</small>
    {groups?.map(g=><Link className="ops-line" key={g.id} to={'/communities/'+g.id+'/admin'}>
      <span><strong>{g.name}</strong><small>{g.admin||'Unassigned'} · {g.members} members · {g.pending} pending{g.requests>0&&' · Election requests: '+g.requests}</small></span>
      <span><small>Revenue</small>{money(g.revenue)}</span><span><small>10% gross</small>{money(Math.floor(g.revenue/10))}</span>
      <span><small>Estimated net</small>{net(Math.floor(g.revenue/10),g.deduction_bps)}</span></Link>)}
    {groups?.length===0&&<p>No matching communities.</p>}</section>;
}

export function Bank({group,member}:{group:string;member:string}){
  const [open,toggle]=useState(false);
  const q=useQuery({queryKey:['bank',group,member],enabled:open,gcTime:0,queryFn:()=>api<{account:string;ifsc:string}>('admin/communities/'+group+'/bank/'+member)});
  return <div><button className="secondary" onClick={()=>toggle(!open)}>{open?'Hide details':'Show payout details'}</button>
    {open&&<><Failure value={q.error?.message}/>{q.isPending?'Opening…':<p>Account {q.data?.account} · IFSC {q.data?.ifsc}</p>}</>}</div>;
}
export function Proof({group,member}:{group:string;member:string}){
  const [open,toggle]=useState(false);
  const q=useQuery({queryKey:['proof',group,member],enabled:open,gcTime:0,queryFn:()=>api<{code:string;image:string}>('communities/'+group+'/proofs/'+member)});
  return <div><button className="secondary" onClick={()=>toggle(!open)}>{open?'Hide proof':'Review proof'}</button>
    {open&&<><Failure value={q.error?.message}/>{q.isPending?'Opening…':<p>{q.data?.code}</p>}{q.data?.image&&<img style={{width:'100%',maxWidth:460}} src={q.data.image} alt="Community membership proof"/>}</>}</div>;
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