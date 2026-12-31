import { z } from 'zod';
import type { Database, DatabaseQuery } from '../api/db.ts';
import { scanRideAlerts } from '../api/ride-alerts.ts';
import { pushMessages } from '../api/browser-push.ts';

type Event = { id: string; type: string; payload: unknown; created_at: Date; attempts: number; schema_version: number };
type Audience = { sql: string; reference: string; explicitActors?: string[] };

function audience(event: Event): Audience | null {
  const payload = z.record(z.string(), z.unknown()).parse(event.payload);
  const identifier = (key: string) => z.uuid().parse(payload[key]);
  switch (event.type) {
    case 'ManagedRouteOpportunity':
      return {reference:identifier('tripId'),sql:`SELECT t.driver_id AS actor_id FROM managed_trips t JOIN route_advice a ON a.trip_id=t.id
        WHERE t.id=$1 AND t.state='published' AND t.departure>now() AND a.gain>0 AND NOT EXISTS(SELECT FROM managed_trip_bookings WHERE trip_id=t.id)`};
    case 'ManagedDriverReapply':
      return {reference:identifier('feedback'),sql:`SELECT f.actor_id FROM driver_feedback f JOIN managed_driver_vehicles v ON v.actor_id=f.actor_id
        WHERE f.id=$1 AND v.state='rejected' AND v.revision=f.revision+1`};
    case 'ManagedDriverStageOnePassed':
      return {reference:identifier('attempt'),explicitActors:[identifier('actorId')],sql:`SELECT actor_id FROM managed_driver_vehicles
        WHERE screening_id=$1 AND actor_id=ANY($5::uuid[]) AND state='pending' AND stage_one_passed`};
    case 'ManagedRideAlertFound':
      return {reference:identifier('alertId'),sql:`SELECT a.actor_id FROM ride_alerts a JOIN managed_accounts m ON m.id=a.actor_id AND m.state='active'
        WHERE a.id=$1 AND a.expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM ride_alert_matches rm JOIN managed_trips t ON t.id=rm.trip_id
          WHERE rm.alert_id=a.id AND t.id=ANY($5::uuid[]) AND t.state='published' AND t.departure>clock_timestamp())`,explicitActors:[identifier('tripId')]};
    case 'ManagedRideAlertExpired':
      return {reference:identifier('alertId'),sql:'SELECT id AS actor_id FROM people WHERE id=ANY($5::uuid[])',explicitActors:[identifier('actorId')]};
    case 'ManagedRideChatMessage':
      return {reference:identifier('tripId'),sql:`SELECT p.id AS actor_id FROM people p JOIN managed_trips t ON t.id=$1
        WHERE p.id=ANY($5::uuid[]) AND t.state IN ('published','active') AND t.arrival>clock_timestamp()-interval '4 hours'
        AND (p.id=t.driver_id OR EXISTS (SELECT 1 FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.passenger_id=p.id AND (b.state='confirmed' OR (b.state='completed' AND b.picked_up_at IS NOT NULL))))`,explicitActors:z.array(z.uuid()).parse(payload.recipients)};
    case 'ManagedSeatRequested':
    case 'ManagedActiveSeatRequested':
    case 'ManagedJourneyUpdated':
    case 'ManagedAlternativeCancelled':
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
  if(event.type==='RideAlertScanTrip'||event.type==='RideAlertScanSearch'){
    const payload=z.object({id:z.uuid(),cursor:z.uuid().optional()}).parse(event.payload);
    await scanRideAlerts(tx,event.type,payload.id,payload.cursor??null);
    return;
  }
  if(event.type==='ManagedRideAlertFound'){
    const {alertId}=z.object({alertId:z.uuid()}).parse(event.payload);
    if(!(await tx.query('SELECT id FROM ride_alerts WHERE id=$1 AND expires_at>clock_timestamp() FOR UPDATE',[alertId])).rows.length)return;
  }
  const selected = audience(event);
  if (!selected) return;
  await tx.query(`INSERT INTO notifications(event_id,actor_id,kind,target_id,created_at)
    SELECT $2,actors.actor_id,$3,$1,$4 FROM (${selected.sql}) actors ON CONFLICT DO NOTHING`,
  [selected.reference, event.id, event.type, event.created_at, ...(selected.explicitActors ? [selected.explicitActors] : [])]);
  if(pushMessages[event.type])await tx.query(`INSERT INTO browser_push_jobs(event_id,account_id,endpoint)
    SELECT n.event_id,n.actor_id,s.endpoint FROM notifications n JOIN browser_push_subscriptions s ON s.account_id=n.actor_id
    WHERE n.event_id=$1 AND n.read_at IS NULL AND n.created_at>clock_timestamp()-interval '20 minutes' ON CONFLICT DO NOTHING`,[event.id]);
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
  return (await db.query(`SELECT event_id,kind,target_id,created_at,read_at FROM notifications WHERE actor_id=$1 AND (kind<>'ManagedRouteOpportunity' OR EXISTS(SELECT FROM route_advice a WHERE a.trip_id=notifications.target_id AND a.gain>0 AND a.checked_at>now()-interval '2 minutes' AND NOT EXISTS(SELECT FROM managed_trip_bookings WHERE trip_id=a.trip_id))) AND (kind<>'ManagedDriverReapply' OR EXISTS(SELECT 1 FROM driver_feedback f JOIN managed_driver_vehicles v ON f.actor_id=v.actor_id WHERE f.id=notifications.target_id AND v.actor_id=$1 AND v.state='rejected' AND v.revision=f.revision+1)) AND (kind<>'ManagedDriverStageOnePassed' OR EXISTS(SELECT 1 FROM managed_driver_vehicles v WHERE v.actor_id=$1 AND v.screening_id=notifications.target_id AND v.state='pending' AND v.stage_one_passed))
    AND (kind<>'ManagedRideChatMessage' OR EXISTS(SELECT 1 FROM managed_trips t WHERE t.id=target_id AND t.state IN ('published','active') AND t.arrival>clock_timestamp()-interval '4 hours'))
    ORDER BY created_at DESC,event_id DESC LIMIT 40`, [actorId])).rows;
}

export async function markNotificationRead(db: Database, actorId: string, id: string) {
  return !!(await db.query(`UPDATE notifications SET read_at=COALESCE(read_at,clock_timestamp())
    WHERE actor_id=$1 AND event_id=$2 RETURNING event_id`, [actorId, id])).rows.length;
}
