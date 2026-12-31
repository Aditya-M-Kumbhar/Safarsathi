import {useQuery} from '@tanstack/react-query';
import {api} from './api.ts';

type Row={rc_result:string|null;week:string;model:string;name_result:string;face_result:string;name_verified:boolean|null;face_verified:boolean|null;n:number;ms:number};
const count=(rows:Row[])=>rows.reduce((sum,r)=>sum+r.n,0);
const rate=(n:number,d:number)=>d?((100*n/d).toFixed(1)+'%'):'—';
const pass=(r:Row)=>r.name_result==='match'&&r.face_result==='match'&&(!r.rc_result||r.rc_result==='match');
const flag=(r:Row)=>[r.name_result,r.face_result,r.rc_result].includes('flag');
const offline=(r:Row)=>!flag(r)&&[r.name_result,r.face_result,r.rc_result].includes('unavailable');
export function findings(form:FormData){
  const read=(key:string)=>form.get(key)==='yes'?true:form.get(key)==='no'?false:undefined;
  return {nameVerified:read('nameVerified'),faceVerified:read('faceVerified')};
}
export function Findings(){
  return <fieldset className="form-panel"><legend>Optional identity findings</legend>
    <small>Record only what you verified from the originals. Leave uncertain checks unrated, even when declining for another reason.</small>
    {['name','face'].map(k=><label key={k}>{k==='name'?'Licence name':'Portrait'}<select name={k+'Verified'} defaultValue="">
      <option value="">Unrated</option><option value="yes">Confirmed match</option><option value="no">Confirmed mismatch</option>
    </select></label>)}</fieldset>;
}
export function Monitoring({actor}:{actor:string}){
  const q=useQuery({queryKey:['screening-metrics',actor],queryFn:()=>api<Row[]>('admin/screening-metrics'),refetchInterval:60000});
  const rows=q.data??[],total=count(rows);
  const passed=count(rows.filter(pass)),flags=count(rows.filter(flag)),unavailable=count(rows.filter(offline));
  return <details className="panel ops-review"><summary><strong>AI performance · Last 28 days</strong> · {total} completed screenings</summary>
    {q.isError?<p role="alert">Metrics unavailable.</p>:q.isPending?<p>Loading…</p>:!total?<p>No completed screenings recorded yet. Tracking begins with this update.</p>:<>
    <div className="ops-metrics">{[['Passed',passed],['Possible mismatch',flags],['Inconclusive',total-passed-flags-unavailable],['Unavailable or unsupported',unavailable]].map(([label,n])=>
      <span key={label}>{n} · {rate(Number(n),total)}<small>{label}</small></span>)}</div>
    <p>Average completion time {(rows.reduce((sum,r)=>sum+r.ms,0)/total/1000).toFixed(1)} seconds</p>
    {(['name','face'] as const).map(k=>{
      const rated=rows.filter(r=>['match','flag'].includes(r[k+'_result' as 'name_result'|'face_result'])&&r[k==='name'?'name_verified':'face_verified']!==null);
      const matched=rated.filter(r=>r[k==='name'?'name_verified':'face_verified']);
      const different=rated.filter(r=>!r[k==='name'?'name_verified':'face_verified']);
      const missed=count(different.filter(r=>r[k==='name'?'name_result':'face_result']==='match'));
      const falseFlags=count(matched.filter(r=>r[k==='name'?'name_result':'face_result']==='flag'));
      return <section key={k}><h3>{k==='name'?'Licence name':'Portrait'} · {count(rated)} rated comparisons</h3>
      <p>Missed mismatches {missed}/{count(different)} · {rate(missed,count(different))}</p>
      <p>False flags {falseFlags}/{count(matched)} · {rate(falseFlags,count(matched))}</p>
      {missed>0&&<p role="alert">Review missed {k} mismatches before changing the pass threshold.</p>}
      {Math.min(count(matched),count(different))<30&&<small>Limited evidence. Avoid drawing conclusions from these rates.</small>}</section>;
    })}
    <p>Compared with explicit admin findings only. Unrated and inconclusive checks are excluded from error rates. These figures may reflect review bias.</p>
    <h3>Weekly results · India time</h3>
    {[...new Set(rows.map(r=>r.week))].map(week=>{
      const group=rows.filter(r=>r.week===week);
      return <div className="ops-line" key={week}><strong>{week}</strong><span>{count(group)} total</span><span>{count(group.filter(pass))} passed</span><span>{count(group.filter(flag))} flagged</span></div>;
    })}
    </>}
  </details>;
}
