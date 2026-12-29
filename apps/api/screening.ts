import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';

const observation=z.object({
  lines:z.array(z.object({text:z.string(),confidence:z.number().min(0).max(100)})),
  distance:z.number().nonnegative().nullable(),
  issue:z.enum(['multiple','missing','quality','duplicate']).nullable()
});
export type Screening={passed:boolean;detail:string};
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
  return issues.length?{passed:false,detail:'Flagged · '+issues.join(' ')}:
    {passed:true,detail:'Checks passed · Licence name and portrait match. Stage 2 requires original document review.'};
}

export async function screen(name:string,licence:Buffer,photo:Buffer):Promise<Screening>{
  if(licence.equals(photo))return {passed:false,detail:'Flagged · Identical files. Request a separate photo.'};
  const python=process.env.SCREENING_PYTHON;
  if(!python)return {passed:false,detail:'Manual review · Automated comparison is offline.'};
  const result=await new Promise<string>((resolve,reject)=>{
    const proc=execFile(python,['-I',fileURLToPath(new URL('./screening.py',import.meta.url))],
      {timeout:60000,maxBuffer:65536,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,OMP_THREAD_LIMIT:'1',OPENBLAS_NUM_THREADS:'1'}},
      (err,out)=>err?reject(err):resolve(out));
    proc.stdin?.on('error',reject);
    proc.stdin?.end(JSON.stringify([licence.toString('base64'),photo.toString('base64')]));
  });
  return assess(name,observation.parse(JSON.parse(result)));
}