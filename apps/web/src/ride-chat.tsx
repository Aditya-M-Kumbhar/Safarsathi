import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChatCircle, PaperPlaneTilt, Star } from '@phosphor-icons/react';
import { api, ApiError, type Bootstrap } from './api.ts';
import { Failure, PageTitle } from './ui.tsx';

interface Message { id:string; body:string; name:string; role:string; mine:boolean; created_at:string }
interface Thread { messages:Message[]; more:boolean }

export function RideChat({data}:{data:Bootstrap}){
  const {id}=useParams();
  const path='managed/trips/'+id+'/chat';
  const query=useQuery({queryKey:['ride-chat',id,data.actor?.id],enabled:!!data.actor,queryFn:()=>api<Thread>(path),refetchInterval:4000,retry:false});
  const [older,setOlder]=useState<Message[]>([]),[more,setMore]=useState<boolean|null>(null);
  const [message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const retry=useRef({message:'',key:''}),end=useRef<HTMLDivElement>(null);
  const latest=query.data?.messages.at(-1)?.id;
  useEffect(()=>{end.current?.scrollIntoView({block:'nearest'});},[latest]);
  if(!data.actor)return <Navigate to={'/auth?next='+encodeURIComponent('/trip/'+id+'/chat')} replace/>;
  const closed=query.error instanceof ApiError&&[403,404].includes(query.error.status);
  const messages=[...new Map([...older,...(query.data?.messages??[])].map(item=>[item.id,item])).values()];
  return <><PageTitle title="Ride chat" description="Private conversation with confirmed participants. Messages are deleted when the ride ends." action={<Link className="secondary" to={'/trip/'+id}>Ride details</Link>}/>
    <section className="panel ride-chat">
      {closed?<div className="chat-empty"><ChatCircle size={32} weight="duotone"/><p>This ride chat has ended or is unavailable to your account.</p></div>:<>
        <Failure value={error||query.error?.message}/>
        {query.isPending&&<p role="status">Loading messages…</p>}
        <div className="chat-messages" aria-live="polite">
          {(more??query.data?.more)&&!!messages.length&&<button className="secondary" onClick={async()=>{try{const result=await api<Thread>(path+'?before='+messages[0].id);setOlder(previous=>[...result.messages,...previous]);setMore(result.more);}catch(e){setError((e as Error).message);}}}>Earlier messages</button>}
          {query.data&&!messages.length&&<div className="chat-empty"><ChatCircle size={32} weight="duotone"/><p>Start the conversation. Agree on pickup details here.</p></div>}
          {messages.map(item=><article key={item.id} className={'chat-message'+(item.mine?' own':'')}><small>{item.mine?'You':item.name} · {item.role==='driver'?'Driver':'Passenger'} · {new Date(item.created_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</small><p>{item.body}</p></article>)}
          <div ref={end}/>
        </div>
        <form className="chat-composer" onSubmit={async event=>{event.preventDefault();if(!message.trim()||busy)return;setBusy(true);setError('');try{if(retry.current.message!==message)retry.current={message,key:crypto.randomUUID()};await api(path,{message},retry.current.key);setMessage('');retry.current={message:'',key:''};await query.refetch();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>
          <textarea aria-label="Message" placeholder="Write a message" maxLength={1000} rows={2} value={message} onChange={event=>setMessage(event.target.value)}/>
          <button className="primary" aria-label="Send message" disabled={busy||!message.trim()||!query.data}><PaperPlaneTilt size={20}/><span>Send</span></button>
        </form>
      </>}
    </section>
  </>;
}
export function RatingBadge({value,count}:{value?:number|null;count?:number}){
  return <span className={'rating-badge'+(count?' rated':'')}><Star weight={count?'fill':'regular'} size={16} aria-hidden="true"/>{count&&value!=null?<>{value.toFixed(1)} <small>({count})</small></>:'Not rated'}</span>;
}
export function RatingControl({bookingId,existing,role}:{bookingId:string;existing?:number|null;role:'driver'|'passenger'}){
  const [selection,setSelection]=useState(0),[saved,setSaved]=useState<number|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const client=useQueryClient();
  if(existing||saved)return <div className="rating-control"><span className="rating-badge rated"><Star weight="fill" size={16}/>{existing??saved} / 5</span><small>Your rating for this {role}</small></div>;
  return <form className="rating-control" onSubmit={async event=>{event.preventDefault();setBusy(true);setError('');try{await api('managed/bookings/'+bookingId+'/rating',{rating:selection});setSaved(selection);await client.invalidateQueries({queryKey:['managed-trip']});}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>
    <strong>Rate your {role}</strong><div className="rating-stars" role="group" aria-label="Choose rating">{[1,2,3,4,5].map(score=><button type="button" key={score} aria-label={score+' out of 5 stars'} aria-pressed={selection===score} onClick={()=>setSelection(score)}><Star size={26} weight={score<=selection?'fill':'regular'}/></button>)}</div>
    <button className="secondary" disabled={!selection||busy}>Submit rating</button><Failure value={error}/>
  </form>;
}
