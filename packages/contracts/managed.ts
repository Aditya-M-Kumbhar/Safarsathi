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
const chosenPoint = z.object({ label: z.string().trim().min(1).max(300), point: punePoint }).strict();
const endpoint = z.union([z.uuid(), chosenPoint]);
function differentEndpoints({ pickup, dropoff }: { pickup: z.infer<typeof endpoint>; dropoff: z.infer<typeof endpoint> }) {
  return typeof pickup === 'string' || typeof dropoff === 'string' ? pickup !== dropoff
    : pickup.point.some((value, index) => value !== dropoff.point[index]);
}
export const tripInput = z.object({ pickup: endpoint, dropoff: endpoint, departure: localInstant,
  seats: z.number().int().min(1).max(6), community: z.uuid().nullable() }).strict()
  .refine(differentEndpoints, 'Choose two different meeting points.');
const seats = z.number().int().min(1).max(6);
export const ridePins = z.object({ pickup:punePoint,dropoff:punePoint }).strict()
  .refine(value => value.pickup.some((part,index) => part !== value.dropoff[index]), 'Choose two different locations.');
export const tripSearch = z.union([
  z.object({ pickup:endpoint,dropoff:endpoint,start:localInstant,seats }).strict()
    .refine(differentEndpoints, 'Choose two different meeting points.'),
  z.object({ date:z.iso.date(),seats,pins:ridePins.optional(),page:z.number().int().min(0).max(100).default(0) }).strict(),
]);
export const ridePhoneInput = z.object({ phone:z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Include the country code, for example +91.').nullable() }).strict();
export type RidePins = z.infer<typeof ridePins>;
export interface RideMatch extends RidePins { pickupDistance: number; dropoffDistance: number; sharedMetres: number }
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
  verification?: 'approved' | 'pending' | 'rejected' | 'revoked';
  match?: RideMatch;
  driver_phone?: string;
  bookings?: { id: string; name: string; seats: number; state: string; picked_up_at: string | null;
    dropped_off_at?: string | null; meeting_segment?: RideMatch | null; passenger_phone?: string | null }[];
  booking_state?: string; booking_id?: string;
}
export interface ManagedLocation { point: Point; accuracy: number; capturedAt: string }
