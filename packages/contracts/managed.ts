import { z } from 'zod';
import { punePoint, type Point } from './road.ts';
import { localInstant } from './index.ts';

export const vehicleInput = z.object({ vehicle: z.string().trim().min(3).max(80),
  plate: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,12}$/),
  seats: z.number().int().min(1).max(6) }).strict();
export const verificationDecision = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approved'), id: z.uuid(), revision: z.number().int().positive(),
    evidence: z.string().trim().min(4).max(100), licence: z.iso.date(), registration: z.iso.date(), insurance: z.iso.date() }).strict(),
  z.object({ decision: z.enum(['rejected','revoked']), id: z.uuid(), revision: z.number().int().positive(),
    reason: z.string().trim().min(8).max(200) }).strict(),
]);
export const tripInput = z.object({ pickup: z.uuid(), dropoff: z.uuid(), departure: localInstant,
  seats: z.number().int().min(1).max(6), community: z.uuid().nullable() }).strict()
  .refine(value => value.pickup !== value.dropoff, 'Choose two different meeting points.');
export const tripSearch = z.object({ pickup: z.uuid(), dropoff: z.uuid(), start: localInstant, seats: z.number().int().min(1).max(6) }).strict();
export const tripLocation = z.object({ sharingId: z.uuid(), point: punePoint, accuracy: z.number().min(0).max(150), capturedAt: localInstant }).strict();

export interface MeetingPlace { id: string; label: string; point: Point }
export interface ManagedVehicle {
  actor_id: string; vehicle: string; plate: string; seat_limit: number; state: string; revision: number;
  valid_until: string | null; name?: string;
}
export interface ManagedTrip {
  id: string; driver_id: string; driver?: string; pickup: string; dropoff: string; departure: string;
  arrival: string; seats: number; state: string; available?: number; is_driver?: boolean;
  vehicle?: string; plate?: string; lines?: Point[][];
  bookings?: { id: string; name: string; seats: number; state: string; picked_up_at: string | null }[];
  booking_state?: string; booking_id?: string;
}
export interface ManagedLocation { point: Point; accuracy: number; capturedAt: string }
