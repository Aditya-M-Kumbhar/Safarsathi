import { z } from 'zod';
import type { Database, DatabaseQuery } from '../api/db.ts';

type Event = { id: string; type: string; payload: unknown; created_at: Date; attempts: number; schema_version: number };
type Audience = { sql: string; reference: string; explicitActors?: string[] };

function audience(event: Event): Audience | null {
  const payload = z.record(z.string(), z.unknown()).parse(event.payload);
  const identifier = (key: string) => z.uuid().parse(payload[key]);
  switch (event.type) {
    case 'ManagedSeatRequested':
    case 'ManagedFareOffered':
    case 'ManagedBookingConfirmed':
    case 'ManagedBookingDeclined':
    case 'ManagedBookingCancelled':
    case 'ManagedTripStarted':
    case 'ManagedPassengerPickedUp':
    case 'ManagedPassengerDroppedOff':
    case 'ManagedTripCompleted':
    case 'ManagedTripCancelled':
      return { reference: identifier('tripId'), sql: 'SELECT id AS actor_id FROM people WHERE id=ANY($5::uuid[])',
        explicitActors: z.array(z.uuid()).parse(payload.recipients) };
    case 'PassengerRequestOpened':
      return { reference: identifier('offerId'), sql: `SELECT r.driver_id AS actor_id FROM offers o JOIN rides r ON r.id=o.ride_id WHERE o.id=$1` };
    case 'BookingConfirmed':
    case 'BookingCancelled':
      return { reference: identifier(event.type === 'BookingConfirmed' ? 'bookingId' : 'id'),
        sql: `SELECT b.actor_id FROM bookings b WHERE b.id=$1 UNION
          SELECT r.driver_id FROM bookings b JOIN rides r ON r.id=b.ride_id WHERE b.id=$1` };
    case 'RideCancelled': {
      const people = z.array(z.uuid()).optional().parse(payload.actors);
      return { reference: identifier('id'), sql: 'SELECT id AS actor_id FROM people WHERE id=ANY($5::uuid[])', explicitActors: people || [] };
    }
    case 'CommunityMembershipApproved':
    case 'CommunityMembershipRejected':
      return { reference: identifier('communityId'), sql: 'SELECT id AS actor_id FROM people WHERE id=ANY($5::uuid[])',
        explicitActors: [identifier('actorId')] };
    case 'InviteRedeemed':
    case 'InviteRevoked':
    case 'RidePublished':
    case 'SafetyReportCreated':
      return null;
    default:
      throw new Error('Unsupported event type');
  }
}
async function notify(tx: DatabaseQuery, event: Event) {
  if (event.schema_version !== 1) throw new Error('Unsupported event version');
  const selected = audience(event);
  if (!selected) return;
  await tx.query(`INSERT INTO notifications(event_id,actor_id,kind,target_id,created_at)
    SELECT $2,actors.actor_id,$3,$1,$4 FROM (${selected.sql}) actors ON CONFLICT DO NOTHING`,
  [selected.reference, event.id, event.type, event.created_at, ...(selected.explicitActors ? [selected.explicitActors] : [])]);
}

export async function dispatchNotifications(db: Database, max = 10) {
  let claimed = 0;
  for (; claimed < max; claimed++) {
    const found = await db.transaction(async tx => {
      const event = (await tx.query<Event>(`SELECT id,type,payload,created_at,attempts,schema_version FROM outbox
        WHERE processed_at IS NULL AND failed_at IS NULL AND available_at<=clock_timestamp()
        ORDER BY available_at,created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
      if (!event) return false;
      await tx.exec('SAVEPOINT notification_delivery');
      try {
        await notify(tx, event);
        await tx.query('UPDATE outbox SET processed_at=clock_timestamp(), attempts=attempts+1 WHERE id=$1', [event.id]);
      } catch (error) {
        await tx.exec('ROLLBACK TO SAVEPOINT notification_delivery');
        if (event.attempts >= 4) {
          await tx.query('UPDATE outbox SET failed_at=clock_timestamp(),attempts=attempts+1 WHERE id=$1', [event.id]);
          console.error(JSON.stringify({ eventId: event.id, problem: 'notification_dead_letter', error: (error as Error).name }));
        } else {
          await tx.query(`UPDATE outbox SET available_at=clock_timestamp()+($2::integer * interval '1 second'),
            attempts=attempts+1 WHERE id=$1`, [event.id, 2 ** event.attempts * 5]);
        }
      }
      return true;
    });
    if (!found) break;
  }
  return claimed;
}

export async function notifications(db: Database, actorId: string) {
  return (await db.query(`SELECT event_id,kind,target_id,created_at,read_at FROM notifications WHERE actor_id=$1
    ORDER BY created_at DESC,event_id DESC LIMIT 40`, [actorId])).rows;
}

export async function markNotificationRead(db: Database, actorId: string, id: string) {
  return !!(await db.query(`UPDATE notifications SET read_at=COALESCE(read_at,clock_timestamp())
    WHERE actor_id=$1 AND event_id=$2 RETURNING event_id`, [actorId, id])).rows.length;
}
