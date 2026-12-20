import { z } from 'zod';

export const id = z.uuid();
export const stop = z.string().min(1).max(32);
export const localInstant = z.iso.datetime({ offset: true });
export const rideInput = z.object({
  origin: stop,
  destination: stop,
  departure: localInstant,
  seats: z.number().int().min(1).max(6),
  public: z.boolean(),
  communities: z.array(id).max(10),
  repeat: z.object({ days: z.array(z.number().int().min(0).max(6)).min(1).max(7), until: z.iso.date() }).strict().optional(),
}).strict().refine(value => value.origin !== value.destination, 'Choose different stops')
  .refine(value => value.public || value.communities.length > 0, 'Choose a visibility scope');

export const searchInput = z.object({
  origin: stop,
  destination: stop,
  earliest: localInstant,
  seats: z.number().int().min(1).max(6),
  scope: z.union([z.literal('general'), id]),
}).strict().refine(value => value.origin !== value.destination, 'Choose different stops');

export const communityInput = z.object({
  name: z.string().trim().min(3).max(70),
  category: z.enum(['Campus', 'Workplace', 'Neighbourhood']),
  description: z.string().trim().min(10).max(400),
}).strict();

export interface Place { id: string; name: string; area: string; lat: number; lon: number }
export interface Membership { id: string; name: string; category: string; description: string; role: string | null; status: string | null }
export interface Actor { id: string; name: string; verified: boolean; assurance?: 'aal1' | 'aal2'; owner?: boolean }
export interface Ride {
  id: string; driver: string; driverId: string; origin: string; destination: string;
  departure: string; arrival: string; seats: number; path: string[]; status: string; seriesId?: string;
}
export interface Match extends Ride { pickup: string; dropoff: string; pickupAt: string; dropoffAt: string; available: number; origin: never; destination: never }
export interface Offer {
  id: string; ride_id: string; actor_id: string; origin: string; destination: string;
  driver_ok: boolean; passenger_ok: boolean; booking_id: string | null; expires: string;
  status: string; pickup_at: string; dropoff_at: string; driver: string; passenger: string;
}
export interface Booking { id: string; origin: string; destination: string; pickup_at: string; dropoff_at: string; driver: string; passenger: string; status: string }
