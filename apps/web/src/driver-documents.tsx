import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Camera, Image as ImageIcon } from '@phosphor-icons/react';
import { api,uploadDriverDocument } from './api.ts';
import { Failure } from './ui.tsx';
const labels={licence:'Driving licence',registration:'Vehicle registration (RC)',aadhaar:'Masked Aadhaar (optional)',photo:'Driver profile photo'};
type Kind=keyof typeof labels;
type Document={id:string;kind:Kind;state:string;created_at:string};
async function cleanPhoto(file:File):Promise<Blob> {
  const image=await createImageBitmap(file);
  try {
    const scale=Math.min(1,1000/Math.max(image.width,image.height));
    const canvas=window.document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    const context=canvas.getContext('2d');if(!context) throw new Error('This photo could not be processed.');
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Choose another photo.')),'image/jpeg',0.88));
  } finally {image.close();}
}
export function DriverDocumentPanel({actor,canUpload}:{actor:string;canUpload:boolean}) {
  const query=useQuery({queryKey:['driver-documents',actor],queryFn:()=>api<Document[]>('managed/documents')});
  const client=useQueryClient();const [busy,setBusy]=useState<Kind|null>(null);const [error,setError]=useState('');const [status,setStatus]=useState('');
  const [photoName,setPhotoName]=useState('');
  const photoInput=useRef<HTMLInputElement>(null);
  const selfieInput=useRef<HTMLInputElement>(null);
  async function refresh(){await client.invalidateQueries({queryKey:['driver-documents',actor]});await client.invalidateQueries({queryKey:['managed-vehicle',actor]});}
  return <section className="verification-documents section-space"><div className="verification-heading"><h2>Verification documents</h2>
    <p>Upload your driving licence and RC for review. For RC PDFs, include both sides on one page or up to four pages. A clear profile photo helps confirmed passengers recognise you. Aadhaar is optional.</p>
    <p className="document-formats">PDF, JPEG or PNG · Up to 5 MB per file. <Link className="document-link" to="/privacy">Privacy Policy</Link></p></div>
    <Failure value={error||query.error?.message}/>{status&&<p className="notice success" role="status">{status}</p>}
    {query.isPending&&<p role="status">Loading documents…</p>}
    {query.data&&<div className="document-grid">{Object.entries(labels).map(([key,label])=>{
      const kind=key as Kind;const existing=query.data.find(item=>item.kind===kind);
      return <section className="panel document-card" key={kind}><h3>{label}</h3>
        {kind==='aadhaar'&&<p className="document-hint">Hide the first eight digits before uploading. <a className="document-link" href="https://myaadhaar.uidai.gov.in/" target="_blank" rel="noreferrer">Get masked Aadhaar from UIDAI</a>.</p>}
        {existing?<><p className={'document-status '+(existing.state==='ready'?'document-status-ready':'')}>{existing.state==='ready'?'Uploaded for review':existing.state==='removing'?'Removal pending':'Upload in progress'}</p>
          <div className="row-actions document-card-actions">{existing.state==='ready'&&<a className="secondary" href={'/api/v1/managed/documents/file/'+existing.id}>Download</a>}
            <button type="button" className="secondary" disabled={busy!==null} onClick={async()=>{setBusy(kind);setError('');setStatus('');try{await api('managed/documents/remove/'+existing.id,{});setStatus('File removed.');if(kind==='photo')setPhotoName('');await refresh();}catch(e){setError((e as Error).message);await refresh();}finally{setBusy(null);}}}>{existing.state==='removing'?'Retry removal':'Remove file'}</button></div></>:
          canUpload?<form className="form-panel document-upload-form" onSubmit={async event=>{event.preventDefault();const fields=new FormData(event.currentTarget);const file=fields.get('file');if(!(file instanceof File)||!file.size)return;setBusy(kind);setError('');setStatus('');try{await uploadDriverDocument(kind,kind==='photo'?await cleanPhoto(file):file);setStatus(label+' uploaded.');if(kind==='photo')setPhotoName('');await refresh();}catch(e){setError((e as Error).message);await refresh();}finally{setBusy(null);}}}>
            {kind==='photo'?<div className="photo-picker">
              <p className="document-hint">Use a clear, recent photo of your face.</p>
              <input hidden ref={photoInput} type="file" name="file" accept="image/*" onChange={event=>setPhotoName(event.currentTarget.files?.[0]?.name??'')}/>
              <input hidden ref={selfieInput} type="file" accept="image/*" capture="user" onChange={event=>{const files=event.currentTarget.files;if(photoInput.current&&files?.length){photoInput.current.files=files;setPhotoName(files[0].name);}}}/>
              <div className="photo-picker-actions"><button type="button" className="primary" disabled={busy!==null} onClick={()=>selfieInput.current?.click()}><Camera size={20} aria-hidden="true"/>Take a selfie</button>
                <button type="button" className="secondary" disabled={busy!==null} onClick={()=>photoInput.current?.click()}><ImageIcon size={20} aria-hidden="true"/>Choose photo</button></div>
              {photoName&&<p className="document-hint photo-selection" role="status">Selected: {photoName}</p>}
            </div>:<label>Choose file<input type="file" name="file" required accept="application/pdf,image/jpeg,image/png"/></label>}
            <label className="check-row"><input type="checkbox" required/><span>{kind==='aadhaar'?'I confirm the first eight digits are masked and consent to offline verification of this optional document.':kind==='photo'?'I consent to review and sharing this photo with confirmed passengers on upcoming or active rides.':'I consent to use of this document for driver and vehicle review.'}</span></label>
            <button className="secondary document-submit" disabled={busy!==null||(kind==='photo'&&!photoName)}>{busy===kind?'Uploading…':'Upload '+(kind==='photo'?'photo':'document')}</button>
          </form>:<p>Save updated vehicle details to upload a file.</p>}
      </section>;
    })}</div>}
  </section>;
}
export function ReviewerDocuments({actor,revision,reviewing=true}:{actor:string;revision:number|undefined;reviewing?:boolean}) {
  const query=useQuery({queryKey:['driver-document-review',actor,revision],queryFn:()=>api<Document[]>('managed/documents/review/'+actor)});
  const client=useQueryClient();const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  return <div className="form-panel reviewer-documents"><h4>Private submitted files</h4><Failure value={error||query.error?.message}/>
    {query.isPending&&<p>Loading documents…</p>}{query.data?.length===0&&<p>No online files. Use the existing offline review procedure.</p>}
    {query.data?.map(doc=><div key={doc.id} className="reviewer-document-row"><div><strong>{labels[doc.kind]}</strong><p className="document-status">{doc.state==='ready'?'Uploaded for review':doc.state==='removing'?'Removal pending':'Upload in progress'}</p></div><div className="row-actions">{doc.state==='ready'&&<a className="secondary" href={'/api/v1/managed/documents/file/'+doc.id}>Download for review</a>}
      <button type="button" className="secondary" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{await api('managed/documents/remove/'+doc.id,{});await client.invalidateQueries({queryKey:['managed-verification-queue']});await query.refetch();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>Remove file</button></div></div>)}
    {reviewing&&!!query.data?.some(doc=>doc.state==='ready')&&<label className="check-row"><input type="checkbox" name="documentsReviewed" required/><span>I inspected the submitted files and verified the required original documents.</span></label>}
    {reviewing&&!!query.data?.some(doc=>doc.kind==='aadhaar'&&doc.state==='ready')&&<label className="check-row"><input type="checkbox" name="aadhaarVerified" required/><span>I confirmed the Aadhaar is masked and checked its UIDAI secure QR or digital signature.</span></label>}
  </div>;
}
