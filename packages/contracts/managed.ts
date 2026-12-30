import { z } from 'zod';
import { wgs84, type Point } from './road.ts';
import { localInstant } from './index.ts';
import { currencies, maxMinor } from '../pricing/contributions.ts';
import { isCountryCode } from '../geo/countries.ts';

export const minorAmount = z.number().int().min(0).max(maxMinor);
export const contributionInput = z.object({ currency:z.string().refine(value => currencies.includes(value)),
  costMinor:minorAmount.optional(), seatMinor:minorAmount }).strict();

export const vehicleInput = z.object({ licenceName:z.string().trim().min(2).max(120).optional(), vehicle: z.string().trim().min(3).max(80),
  plate: z.string().trim().toUpperCase().min(2).max(20).regex(/^[\p{L}\p{N}]+(?:[ .-][\p{L}\p{N}]+)*$/u),
  registrationRegion:z.string().trim().toUpperCase().regex(/^[A-Z]{2}(?:-[A-Z0-9]{1,3})?$/).default('IN'),
  seats: z.number().int().min(1).max(6),vehicleType:z.enum(['car','motorcycle']).optional() }).strict();
const assessmentFields={nameVerified:z.boolean().optional(),faceVerified:z.boolean().optional()};
export const verificationDecision = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approved'), id: z.uuid(), revision: z.number().int().positive(),
    ...assessmentFields,documentsVersion:z.number().int().nonnegative().optional(), documentsReviewed:z.boolean().optional(), aadhaarVerified:z.boolean().optional(), evidence: z.string().trim().min(4).max(100), licence: z.iso.date(), registration: z.iso.date(), insurance: z.iso.date() }).strict(),
  z.object({ decision: z.enum(['rejected','revoked']), id: z.uuid(), revision: z.number().int().positive(),
    ...assessmentFields,documentsVersion:z.number().int().nonnegative().optional(), reason: z.string().trim().min(8).max(200) }).strict(),
]);
const chosenPoint = z.object({ label: z.string().trim().min(1).max(300), point: wgs84 }).strict();
const endpoint = z.union([z.uuid(), chosenPoint]);
function differentEndpoints({ pickup, dropoff }: { pickup: z.infer<typeof endpoint>; dropoff: z.infer<typeof endpoint> }) {
  return typeof pickup === 'string' || typeof dropoff === 'string' ? pickup !== dropoff
    : pickup.point.some((value, index) => value !== dropoff.point[index]);
}
export const tripInput = z.object({ pickup: endpoint, dropoff: endpoint, departure: localInstant,
  seats: z.number().int().min(1).max(6), community: z.uuid().nullable(), contribution:contributionInput.optional(),
  country:z.string().refine(isCountryCode).optional() }).strict()
  .refine(differentEndpoints, 'Choose two different meeting points.');
const seats = z.number().int().min(1).max(6);
export const ridePins = z.object({ pickup:wgs84,dropoff:wgs84 }).strict()
  .refine(value => value.pickup.some((part,index) => part !== value.dropoff[index]), 'Choose two different locations.');
export const tripSearch = z.union([
  z.object({ pickup:endpoint,dropoff:endpoint,start:localInstant,seats }).strict()
    .refine(differentEndpoints, 'Choose two different meeting points.'),
  z.object({ date:z.iso.date(), timeZone:z.string().max(64).refine(zone => {
    if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return false;
    try { new Intl.DateTimeFormat('en', { timeZone:zone }); return true; } catch { return false; }
  }).default('Asia/Kolkata'), seats,pins:ridePins.optional(),page:z.number().int().min(0).max(100).default(0),
  country:z.string().refine(isCountryCode).optional(), remember:z.boolean().optional(),
  alertLabels:z.object({pickup:z.string().trim().min(1).max(300),dropoff:z.string().trim().min(1).max(300)}).strict().optional() }).strict(),
]);
export const ridePhoneInput = z.object({ phone:z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Include the country code, for example +91.').nullable() }).strict();
export type RidePins = z.infer<typeof ridePins>;
export interface RideAlert { id:string;date:string;timeZone:string;country:string|null;seats:number;pins:RidePins;pickupLabel:string;dropoffLabel:string;expiresAt:string }
export interface WalkingLeg { metres:number; seconds:number }
export interface RideMatch extends RidePins { pickupDistance: number; dropoffDistance: number; sharedMetres: number; estimatedPickup?: string;
  coveragePercent?: number; matchPercent?:number; fareMinor?: number; requestedPins?:RidePins; pickupWalk?:WalkingLeg; dropoffWalk?:WalkingLeg; pickupLabel?:string; dropoffLabel?:string }
export interface MeetingPlan { match:RideMatch; token:string }
export const tripLocation = z.object({ sharingId: z.uuid(), point: wgs84, accuracy: z.number().min(0).max(150), capturedAt: localInstant }).strict();

export interface MeetingPlace { id: string; label: string; point: Point }
export interface ManagedVehicle {
  feedback?:{revision:number;comment:string;sent_at:string}[]|null;
  licence_name?:string|null; stage_one_passed?:boolean;
  actor_id: string; vehicle: string; plate: string; seat_limit: number; state: string; revision: number;
  driver_suspended?:boolean; documents_version?:number; valid_until: string | null; name?: string; registration_region?: string; vehicle_type?:'car'|'motorcycle'|null;
}
export interface ItineraryAction { bookingId:string; name:string; seats:number; kind:'pickup'|'dropoff'; completed:boolean }
export interface ItineraryStop { id:string; point:Point; label:string; progress:number; kind:'start'|'meeting'|'destination';
  actions:ItineraryAction[]; completed:boolean }
export interface DriverItinerary { version:string; stops:ItineraryStop[]; routeMetres:number; routeSeconds:number; pathMetres:number; confirmedPassengers:number }
export interface ManagedTrip {
  id: string; driver_id: string; driver?: string; pickup: string; dropoff: string; departure: string;
  arrival: string; seats: number; state: string; available?: number; is_driver?: boolean;
  pickup_point?:Point; dropoff_point?:Point;
  country_code?:string; vehicle_type?:'car'|'motorcycle'|null; sharing_id?:string|null;
  route_metres?:number; route_seconds?:number; itinerary?:DriverItinerary;
  vehicle?: string; plate?: string; lines?: Point[][];
  verification?: 'approved' | 'pending' | 'rejected' | 'revoked';
  match?: RideMatch;
  fare_minor?: number; currency?: string;
  driver_phone?: string;
  bookings?: ManagedBooking[];
  booking_state?: string; booking_id?: string;
  driver_rating?:number|null; driver_rating_count?:number;
  driver_member?:boolean; driver_verified?:boolean;
}
export interface ManagedBooking {
  id:string; name:string; seats:number; state:string; picked_up_at:string|null;
  passenger_rating?:number|null; passenger_rating_count?:number; given_rating?:number|null;
  passenger_member?:boolean;
  dropped_off_at?:string|null; meeting_segment?:RideMatch|null; passenger_phone?:string|null;
  fare_minor?:number; fare_ceiling_minor?:number; fare_revision?:number; fare_proposer?:'driver'|'passenger';
  segment_start_mm?:number|string|null; segment_end_mm?:number|string|null;
}
export interface ManagedLocation { point: Point; accuracy: number; capturedAt: string }
export interface TrafficSection { from:number; to:number; multiplier:number; speedKph:number; state:'clear'|'slow'|'heavy' }
export interface TrafficSnapshot { source:'route-corridor'|'valhalla'; observedAt:string; coverage:number; sections:TrafficSection[] }
