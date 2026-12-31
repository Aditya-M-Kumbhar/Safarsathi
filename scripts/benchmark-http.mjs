import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';

const {values}=parseArgs({options:{
  requests:{type:'string',default:'1000'}, concurrency:{type:'string',default:'1000'},
  mix:{type:'string',default:'mixed'}, staging:{type:'string'}, revision:{type:'string'},
  date:{type:'string'}, port:{type:'string',default:'4321'},
}});

function integer(value,min,max){
  const number=Number(value);
  if(!Number.isInteger(number)||number<min||number>max)throw new Error(`Expected an integer between ${min} and ${max}.`);
  return number;
}

const count=integer(values.requests,1,100000);
const concurrency=integer(values.concurrency,1,Math.min(count,2000));
if(!['mixed','bootstrap','search','health'].includes(values.mix))throw new Error('Unknown request mix.');

async function request(url,options){
  const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!response.ok){await response.body?.cancel();throw new Error(`HTTP ${response.status}`);}
  return {data:await response.json(),headers:response.headers};
}

async function run(origin,mode,sessions,search){
  const endpoints={
    health:{path:'health',valid:data=>data.ready===true&&data.mode===mode},
    bootstrap:{path:'bootstrap',valid:data=>data.mode===mode&&data.actor===null},
    search:{path:mode==='development'?'search':'managed/search',valid:mode==='development'?data=>data.matches?.length>0:data=>data.rides?.length>0},
  };
  const send=async (name,index)=>{
    const endpoint=endpoints[name];
    const options=name==='search'?{method:'POST',headers:{...search.headers,...sessions[index%sessions.length]},body:JSON.stringify(search.body)}:undefined;
    const {data}=await request(`${origin}/api/v1/${endpoint.path}`,options);
    if(!endpoint.valid(data))throw new Error('Unexpected response');
  };
  const mix=values.mix==='mixed'?['bootstrap','search']:[values.mix];
  for(const name of mix){
    const sessionsToCheck=name==='search'?sessions.length:1;
    for(let index=0;index<sessionsToCheck;index++)await send(name,index);
  }
  const timings=Object.fromEntries(mix.map(name=>[name,[]]));
  const errors={};
  let next=0;
  const started=performance.now();
  await Promise.all(Array.from({length:concurrency},async()=>{
    while(next<count){
      const index=next++;
      const name=mix[index%mix.length];
      const sent=performance.now();
      try{await send(name,Math.floor(index/mix.length));timings[name].push(performance.now()-sent);}
      catch(error){const key=`${name}: ${error.message}`;errors[key]=(errors[key]??0)+1;}
    }
  }));
  const elapsed=performance.now()-started;
  const summarize=durations=>{
    durations.sort((a,b)=>a-b);
    const percentile=p=>Math.round(durations[Math.ceil(p*durations.length)-1]);
    return {success:durations.length,p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99)};
  };
  console.log(JSON.stringify({mode,count,concurrency,mix:values.mix,searchSessions:mix.includes('search')?sessions.length:0,elapsedMs:Math.round(elapsed),
    requestsPerSecond:Math.round(count/elapsed*1000),...summarize(Object.values(timings).flat()),
    byEndpoint:Object.fromEntries(Object.entries(timings).map(([key,durations])=>[key,summarize(durations)])),errors}));
  if(Object.keys(errors).length)process.exitCode=1;
}

async function fixture(){
  const port=integer(values.port,1024,65535);
  const origin=`http://127.0.0.1:${port}`;
  const dataDir=await mkdtemp(join(tmpdir(),'safar-http-'));
  const child=spawn(process.execPath,['--import','tsx','apps/api/main.ts'],{windowsHide:true,stdio:['ignore','ignore','inherit'],env:{
    APP_ENV:'development',SYSTEMROOT:process.env.SYSTEMROOT,PORT:String(port),HOST:'127.0.0.1',PUBLIC_APP_URL:origin,LOCAL_DATA_DIR:dataDir,
  }});
  const closed=once(child,'close');
  try{
    let ready=false;
    for(let attempt=0;attempt<60&&child.exitCode===null;attempt++){
      ready=(await request(`${origin}/api/v1/ready`).catch(()=>null))?.data.ready===true;
      if(ready)break;
      await delay(500);
    }
    if(!ready)throw new Error('The local fixture server did not become ready.');
    const headers={origin,'content-type':'application/json'};
    const {headers:session}=await request(`${origin}/api/v1/auth/local`,{method:'POST',headers,body:JSON.stringify({profile:'passenger',consent:'v2'})});
    const cookie=session.get('set-cookie')?.split(';')[0];
    await run(origin,'development',[{cookie}],{headers,body:{origin:'wakad',destination:'coep',earliest:new Date().toISOString(),seats:1,scope:'general'}});
  }finally{
    child.kill();
    await closed;
    await rm(dataDir,{recursive:true,force:true});
  }
}

async function staging(){
  const url=new URL(values.staging);
  if(url.protocol!=='https:'||url.href!==url.origin+'/'||!/^[a-f0-9]{40}$/.test(values.revision??''))
    throw new Error('Staging requires an exact HTTPS origin and a verified deployment revision.');
  if(['ridensync.in','www.ridensync.in','safar-sathi-iqtm.onrender.com'].includes(url.hostname))
    throw new Error('This origin serves the live site. Use an isolated staging service.');
  const origin=url.origin;
  const {data}=await request(`${origin}/api/v1/health`);
  const {headers}=await request(`${origin}/api/v1/ready`);
  if(data.mode!=='pilot'||headers.get('x-deployment-revision')!==values.revision)
    throw new Error('The staging profile or deployed revision does not match.');
  const testSearch=['mixed','search'].includes(values.mix);
  const cookies=testSearch?(process.env.STAGING_LOAD_COOKIES??'').split('\n').map(value=>value.trim()).filter(Boolean):[];
  if(testSearch&&(!cookies.length||!/^\d{4}-\d{2}-\d{2}$/.test(values.date??'')))
    throw new Error('Managed search needs staging session cookies in STAGING_LOAD_COOKIES and a staging test date.');
  const search={headers:{origin,'content-type':'application/json'},body:{date:values.date,timeZone:'Asia/Kolkata',seats:1,page:0}};
  const sessions=[];
  const actors=new Set();
  for(const cookie of cookies){
    const {data:session}=await request(`${origin}/api/v1/bootstrap`,{headers:{cookie}});
    if(!session.actor?.id||session.actor.owner||typeof session.csrfToken!=='string'||actors.has(session.actor.id))
      throw new Error('Provide distinct staging rider sessions without platform owner access.');
    actors.add(session.actor.id);
    sessions.push({cookie,'X-CSRF-Token':session.csrfToken});
  }
  await run(origin,'pilot',sessions,search);
}

if(values.staging)await staging();
else await fixture();
