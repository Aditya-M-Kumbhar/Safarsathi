import type { Actor, Booking, Membership, Offer, Place, Ride } from '../../../packages/contracts/index.ts';
import type { BillingStatus } from '../../../packages/contracts/billing.ts';

export interface Bootstrap {
  actor: Actor | null; places: Place[]; communities: Membership[]; mapStyle: string;
  mode: 'development' | 'pilot' | 'production'; roadPreview: boolean; bookingsOpen: boolean;
  managed: { open: boolean; contributionsOpen?:boolean; canReview: boolean; canOperate: boolean } | null;
  billing?: BillingStatus | null;
  support: { open: boolean; canReview: boolean; canConfigure: boolean };
}
export interface Match { id: string; driver: string; pickup: string; dropoff: string; pickupAt: string; dropoffAt: string; available: number; path: string[] }
export interface Results { matches: Match[]; partial: boolean }
export interface MyRides { rides: Ride[]; offers: Offer[]; bookings: Booking[] }
let csrfToken: string | undefined;

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, payload?: unknown, key?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: payload === undefined ? undefined : { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}),
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal,
  });
  const data = await response.json().catch(() => {
    if (signal?.aborted) signal.throwIfAborted();
    if (response.ok) throw new ApiError('RideNSync returned an unreadable response. Try again.', response.status);
    return null;
  });
  if (!response.ok) throw new ApiError(typeof data?.message === 'string' ? data.message : 'RideNSync is temporarily unavailable. Try again.', response.status);
  if (path === 'bootstrap' || path === 'auth/mfa/verify' || path === 'auth/logout')
    csrfToken = typeof data?.csrfToken === 'string' ? data.csrfToken : undefined;
  return data as T;
}

export async function uploadDriverDocument(kind:string,file:Blob) {
  const response=await fetch('/api/v1/managed/documents/upload?'+new URLSearchParams({kind,consent:'true'}),{
    method:'POST',headers:{'Content-Type':'application/octet-stream',...(csrfToken?{'X-CSRF-Token':csrfToken}:{})},body:file,
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new ApiError(data.message||'The document could not be uploaded.',response.status);
  return data as {id:string};
}

export async function uploadSafetyEvidence(reportId:string,file:Blob){
  const response=await fetch('/api/v1/safety/reports/'+reportId+'/evidence',{
    method:'POST',headers:{'Content-Type':'application/octet-stream',...(csrfToken?{'X-CSRF-Token':csrfToken}:{})},body:file,
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new ApiError(data.message||'Evidence could not be uploaded.',response.status);
  return data as {id:string};
}
