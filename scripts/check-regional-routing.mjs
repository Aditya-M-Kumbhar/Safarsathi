import {readFileSync} from 'node:fs';
const config=JSON.parse(readFileSync(new URL('../compose.routing.yaml',import.meta.url),'utf8'));
const samples={
  in:[[73.80,18.68],[74.58,18.15]],
  us:[[-118.2437,34.0522],[-117.1611,32.7157]],
  ca:[[-79.38,43.65],[-75.69,45.42]],
  gb:[[-0.1276,51.5072],[-1.2577,51.752]],
  au:[[151.21,-33.87],[149.13,-35.28]],
  de:[[13.405,52.52],[12.37,51.34]]
};
const args=process.argv.slice(2);
const volumes=new Set();
for(const [id,pair] of Object.entries(samples)){
  const svc=config.services['valhalla-'+id];
  const port=svc.ports[0].split(':');
  const volume=svc.volumes[0].split(':')[0];
  if(port[0]!=='127.0.0.1'||port[2]!=='8002'||volumes.has(volume)||!config.volumes[volume]||
    new URL(svc.environment.tile_urls).hostname!=='download.geofabrik.de'||svc.profiles[0]!==id)throw Error('Invalid service '+id);
  volumes.add(volume);
  if(!args.includes(id))continue;
  const base=process.env['VALHALLA_'+id.toUpperCase()+'_URL']||'http://127.0.0.1:'+port[1];
  for(const points of [pair,[...pair].reverse()]){
    const result=await fetch(base.replace(/\/$/,'')+'/route',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({locations:points.map(([lon,lat])=>({lon,lat})),costing:'auto',units:'kilometers'}),
      redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!result.ok)throw Error(id+' returned '+result.status);
    const {trip}=await result.json();
    if(!trip?.legs?.[0]?.shape||!(trip.summary.length>0&&trip.summary.time>0))throw Error('No road route for '+id);
    console.log(id,trip.summary.length,'km',Math.round(trip.summary.time/60),'min');
  }
}
if(!args.length||args.some(a=>a!=='--config'&&!Object.hasOwn(samples,a)))throw Error('Provide --config or country codes');
if(args.includes('--config'))console.log('Six isolated service definitions checked. No live routes tested by --config.');
