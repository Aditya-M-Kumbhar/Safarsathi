import type { Actor, Booking, Membership, Offer, Place, Ride } from '../../../packages/contracts/index.ts';

export interface Bootstrap {
  actor: Actor | null; places: Place[]; communities: Membership[]; mapStyle: string;
  mode: 'development' | 'pilot' | 'production'; roadPreview: boolean; bookingsOpen: boolean;
}
export interface Match { id: string; driver: string; pickup: string; dropoff: string; pickupAt: string; dropoffAt: string; available: number; path: string[] }
export interface Results { matches: Match[]; partial: boolean }
export interface MyRides { rides: Ride[]; offers: Offer[]; bookings: Booking[] }

export async function api<T>(path: string, payload?: unknown, key?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: payload === undefined ? undefined : { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'SafarSathi is temporarily unavailable. Try again.');
  return data as T;
}
