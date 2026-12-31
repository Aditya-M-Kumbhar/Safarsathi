import {readFile} from 'node:fs/promises';
import {z} from 'zod';
import {wgs84,type Point} from '../packages/contracts/road.ts';
import {routeSegments,projectSegments,metresBetween} from '../packages/geo/geometry.ts';

const sample=z.object({metres:z.number().positive(),line:z.array(wgs84).min(2).max(30000)});
const cases=z.array(z.object({label:z.string(),reference:sample,actual:sample})).min(1);
function coverage(line:Point[],other:Point[]){
  const path=routeSegments([line]),against=routeSegments([other]);
  const length=path.reduce((sum,s)=>sum+s.length,0);
  if(!length)throw Error('Empty path');
  const count=Math.min(1000,Math.max(20,Math.ceil(length/50)));
  let matched=0,index=0,progress=0;
  for(let i=0;i<count;i++){
    const distance=(i+0.5)*length/count;
    while(index+1<path.length&&path[index+1].start<=distance)index++;
    const part=path[index],f=(distance-part.start)/part.length;
    const point:Point=[part.from[0]+part.deltaLon*f,part.from[1]+part.deltaLat*f];
    const hit=projectSegments(against,point,35).filter(x=>x.progress>=progress).sort((a,b)=>a.metresFromPath-b.metresFromPath)[0];
    if(hit){matched++;progress=hit.progress;}
  }
  return matched/count;
}
const input=cases.parse(JSON.parse(await readFile(process.argv[2],'utf8')));
console.table(input.map(({label,reference,actual})=>{
  const a=actual.line,b=reference.line;
  if(metresBetween(a[0],b[0])>75||metresBetween(a.at(-1)!,b.at(-1)!)>75)throw Error('Endpoint mismatch for '+label);
  return {label,distanceErrorPct:(100*Math.abs(actual.metres/reference.metres-1)).toFixed(2),
    orderedOverlapPct:(100*Math.min(coverage(a,b),coverage(b,a))).toFixed(2)};
}));
