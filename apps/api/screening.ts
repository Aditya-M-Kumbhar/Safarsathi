import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';

const observation=z.object({
  lines:z.array(z.object({text:z.string(),confidence:z.number().min(0).max(100)})),
  distance:z.number().nonnegative().nullable(),
  issue:z.enum(['multiple','missing','quality','duplicate']).nullable()
});
export type Result='match'|'flag'|'uncertain'|'unavailable';
export type Screening={rcResult?:Result;nameResult?:Result;faceResult?:Result;passed:boolean;detail:string};
const tokens=(s:string):string[]=>s.normalize('NFKC').toLocaleLowerCase('en-IN').match(/[\p{L}\p{M}]+/gu)??[];
const signature=(s:string)=>tokens(s).sort().join(' ');

export function assess(name:string,input:z.infer<typeof observation>):Screening{
  const issues:string[]=[];
  const expected=signature(name);
  const labelled=input.lines.filter(line=>/^\s*(?:full\s+)?name\b/i.test(line.text));
  const exact=labelled.filter(line=>{
    const value=line.text.replace(/^\s*(?:full\s+)?name\b[\s:.-]*/i,'');
    return !/\d/.test(value)&&signature(value)===expected;
  });
  if(tokens(name).length<2||/\d/.test(name)||!labelled.length)
    issues.push('Read the full licence name manually. A reliable name field was not found.');
  else if(exact.length!==labelled.length)
    issues.push('Name mismatch or conflicting OCR. Compare the entered name with the licence holder field.');
  else if(!exact.some(line=>line.confidence>=85))
    issues.push('Low OCR confidence. Inspect the printed name.');
  const reliable=labelled.filter(line=>line.confidence>=85);
  const nameResult:Result=!issues.length?'match':tokens(name).length>=2&&!exact.length&&reliable.length>=2&&
    new Set(reliable.map(x=>signature(x.text))).size===1&&tokens(reliable[0].text).length>=3?'flag':'uncertain';
  if(nameResult==='uncertain'&&issues.length)issues[0]='Name reading inconclusive. Check the licence holder field manually.';
  const faceResult:Result=input.issue||input.distance===null||!Number.isFinite(input.distance)||input.distance<0?'uncertain':
    input.distance>0.55?'flag':input.distance>0.44?'uncertain':'match';
  const faceIssue={
    duplicate:'Identical files. Request a separate driver photo.',
    missing:'No clear face detected. Review both images.',
    multiple:'Multiple faces detected. Identify the licence holder manually.',
    quality:'Portrait too small or blurred. Inspect the originals.'
  };
  if(input.issue)issues.push(faceIssue[input.issue]);
  else if(input.distance===null)issues.push('Check that each image contains one clear face.');
  else if(!Number.isFinite(input.distance)||input.distance<0||input.distance>0.44)
    issues.push(input.distance!>0.55?'Possible face mismatch. Compare both portraits manually.':'Uncertain face match. Compare both portraits manually.');
  return issues.length?{nameResult,faceResult,passed:false,detail:(nameResult==='flag'||faceResult==='flag'?'Flagged · ':'Manual review · ')+issues.join(' ')}:
    {nameResult,faceResult,passed:true,detail:'Checks passed · Licence name and portrait match. Stage 2 requires original document review.'};
}

type Line={text:string;confidence:number};
export function registrationCheck(plate:string,vehicle:string,lines:Line[]):Result{
  const clean=(s:string)=>s.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const field=(pattern:RegExp)=>new Set(lines.filter(l=>l.confidence>=85).map(l=>clean(l.text.match(pattern)?.[1]??'')).filter(Boolean));
  const plates=field(/^\s*(?:registration|regn|reg|vehicle)\.?\s*(?:no\.?|number|#)\s*[:.-]?\s*(.+)$/i);
  const models=field(/^\s*(?:maker['’]?s?\s+(?:class|model)|model(?:\s+name)?|make\s*\/\s*model|vehicle\s+model)\s*[:.-]?\s*(.+)$/i);
  const makes=field(/^\s*(?:maker(?:['’]s)?(?:\s+name)?|make|manufacturer)\s*[:.-]\s*(.+)$/i);
  if(plates.size!==1||clean(plate).length<4)return 'uncertain';
  if(!plates.has(clean(plate)))return 'flag';
  if(models.size!==1||makes.size>1)return 'uncertain';
  const normalizeMake=(v:string)=>v.replace(/(?:MOTORSPASSENGERVEHICLES(?:LIMITED|LTD)|MOTORSLIMITED|MOTORSLTD|MOTORS|LIMITED|LTD)$/,'');
  const make=normalizeMake([...makes][0]??'');
  const words=(v:string):string[]=>v.toUpperCase().match(/[A-Z0-9]+/g)??[];
  const entered=words(vehicle.replace(/\b(white|black|grey|gray|red|blue|silver|green|yellow|brown|orange)\s*$/i,''));
  if(!entered.length)return 'uncertain';
  const readable=lines.filter(l=>l.confidence>=85).map(l=>l.text.match(/^\s*(?:maker['’]?s?\s+(?:class|model)|model(?:\s+name)?|make\s*\/\s*model|vehicle\s+model)\s*[:.-]?\s*(.+)$/i)?.[1]).find(Boolean);
  if(!readable)return 'uncertain';
  const parts=words(readable);
  const prefix=(tokens:string[],target:string)=>tokens.some((_,i)=>tokens.slice(0,i+1).join('')===target);
  if(make&&!prefix(entered,make))return 'uncertain';
  const full=entered.join('');
  if(make&&full===make)return 'uncertain';
  if(!make&&entered.length<2)return 'uncertain';
  const printed=make&&!prefix(parts,make)?[make,...parts]:parts;
  if(prefix(printed,full))return 'match';
  return make&&parts.length?'flag':'uncertain';
}

export async function screen(name:string,licence:Buffer,photo:Buffer,rc?:{bytes:Buffer;plate:string;vehicle:string}):Promise<Screening>{
  if(licence.equals(photo))return {passed:false,faceResult:'uncertain',detail:'Manual review · Identical files. Request a separate photo.'};
  const python=process.env.SCREENING_PYTHON;
  if(!python)return {passed:false,detail:'Manual review · Automated comparison is offline.'};
  const result=await new Promise<string>((resolve,reject)=>{
    const proc=execFile(python,['-I',fileURLToPath(new URL('./screening.py',import.meta.url))],
      {timeout:145000,maxBuffer:65536,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,OMP_THREAD_LIMIT:'1',OPENBLAS_NUM_THREADS:'1'}},
      (err,out)=>err?reject(err):resolve(out));
    proc.stdin?.on('error',reject);
    proc.stdin?.end(JSON.stringify([licence.toString('base64'),photo.toString('base64'),...(rc?[rc.bytes.toString('base64')]:[])]));
  });
  const data=observation.extend({registration:observation.shape.lines}).parse(JSON.parse(result));
  return {...assess(name,data),rcResult:rc?registrationCheck(rc.plate,rc.vehicle,data.registration):'unavailable'};
}