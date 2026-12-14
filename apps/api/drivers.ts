import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import { vehicleInput, verificationDecision, type ManagedVehicle } from '../../packages/contracts/managed.ts';
import { punePoint } from '../../packages/contracts/road.ts';
import type { Database, DatabaseQuery } from './db.ts';
import { DomainError } from './market.ts';

type Role = 'vehicle_reviewer' | 'operations_admin';
export const blocked = (message: string) => new DomainError(409, 'CONFLICT', message);
export const missing = () => new DomainError(404, 'NOT_FOUND', 'This item is unavailable.');
export const forbidden = () => new DomainError(403, 'FORBIDDEN', 'You do not have permission for this action.');
export async function databaseTime(db: DatabaseQuery) {
  return (await db.query<{ time: Date }>('SELECT clock_timestamp() AS time')).rows[0].time;
}

async function audit(tx: DatabaseQuery, actor: string, action: string, subject: string | null, reason: string) {
  await tx.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES ($1,$2,$3,$4,$5)',
    [randomUUID(), actor, action, subject, reason]);
}
export async function managedEvent(tx: DatabaseQuery, kind: string, trip: string, recipients: string[]) {
  await tx.query('INSERT INTO outbox(id,type,payload) VALUES ($1,$2,$3)', [randomUUID(), kind, JSON.stringify({ tripId: trip, recipients })]);
}
export async function cancelManagedTrip(tx: DatabaseQuery, trip: string) {
  await tx.query("UPDATE managed_trips SET state='cancelled' WHERE id=$1", [trip]);
  const affected = (await tx.query<{ passenger_id: string }>(`UPDATE managed_trip_bookings SET state='cancelled'
    WHERE trip_id=$1 AND state IN ('pending','confirmed') RETURNING passenger_id`, [trip])).rows;
  await tx.query('DELETE FROM managed_trip_location WHERE trip_id=$1', [trip]);
  await managedEvent(tx, 'ManagedTripCancelled', trip, affected.map(row => row.passenger_id));
}

export class DriverOperations {
  constructor(private readonly db: Database) {}
  async authorized(actor: Actor | null, role: Role, db: DatabaseQuery = this.db) {
    return Boolean(actor?.assurance === 'aal2' && (await db.query(
      `SELECT 1 FROM platform_roles JOIN managed_accounts a ON a.id=account_id
       WHERE account_id=$1 AND role=$2 AND a.state='active'`, [actor.id, role])).rows.length);
  }
  private async requireRole(tx: DatabaseQuery, actor: Actor, role: Role) {
    if (!await this.authorized(actor, role, tx)) throw forbidden();
  }
  async settings(actor: Actor | null) {
    return { open: (await this.db.query('SELECT m.open AND s.open AS open FROM managed_market_policy m CROSS JOIN support_policy s WHERE m.singleton AND s.singleton')).rows[0]?.open === true,
      canReview: await this.authorized(actor, 'vehicle_reviewer'), canOperate: await this.authorized(actor, 'operations_admin') };
  }
  async vehicle(actor: string) {
    return (await this.db.query<ManagedVehicle & Record<string, unknown>>(`SELECT actor_id,vehicle,plate,seat_limit,state,revision,valid_until
      FROM managed_driver_vehicles WHERE actor_id=$1`, [actor])).rows[0] || null;
  }
  async queue(actor: Actor) {
    await this.requireRole(this.db, actor, 'vehicle_reviewer');
    return (await this.db.query(`SELECT v.actor_id,v.vehicle,v.plate,v.seat_limit,v.state,v.revision,v.valid_until,p.name
      FROM managed_driver_vehicles v JOIN people p ON p.id=v.actor_id
      WHERE v.state IN ('pending','approved') ORDER BY (v.state='pending') DESC,v.review_after LIMIT 100`)).rows;
  }
  async submit(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    const value = vehicleInput.parse(payload);
    if (!(await tx.query("SELECT 1 FROM managed_accounts WHERE id=$1 AND state='active'", [actor.id])).rows.length) throw forbidden();
    const current = (await tx.query('SELECT state FROM managed_driver_vehicles WHERE actor_id=$1', [actor.id])).rows[0];
    if (current?.state === 'pending') throw blocked('Your previous submission is still awaiting review.');
    if ((await tx.query(`SELECT 1 FROM managed_trips WHERE driver_id=$1
      AND (state='active' OR (state='published' AND departure>clock_timestamp())) LIMIT 1`, [actor.id])).rows.length)
      throw blocked('Complete or cancel your scheduled rides before updating your vehicle.');
    await tx.query(`INSERT INTO managed_driver_vehicles(actor_id,vehicle,plate,seat_limit,state) VALUES ($1,$2,$3,$4,'pending')
      ON CONFLICT (actor_id) DO UPDATE SET vehicle=EXCLUDED.vehicle,plate=EXCLUDED.plate,
      seat_limit=EXCLUDED.seat_limit,state='pending',revision=managed_driver_vehicles.revision+1,
      review_after=clock_timestamp(),reviewer_id=NULL,evidence_ref=NULL,licence_until=NULL,
      registration_until=NULL,insurance_until=NULL,valid_until=NULL`, [actor.id,value.vehicle,value.plate,value.seats]);
    return { id: actor.id };
  }
  async review(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'vehicle_reviewer');
    const value = verificationDecision.parse(payload);
    if (value.id === actor.id) throw forbidden();
    const target = (await tx.query<{ state: string; revision: number; plate: string }>(
      'SELECT state,revision,plate FROM managed_driver_vehicles WHERE actor_id=$1', [value.id])).rows[0];
    if (!target || target.revision !== value.revision || target.state !== (value.decision === 'revoked' ? 'approved' : 'pending'))
      throw blocked('Refresh the verification queue. The submission has changed.');
    if (value.decision === 'approved') {
      const limit = new Date([value.licence,value.registration,value.insurance].sort()[0] + 'T23:59:59+05:30');
      if (limit <= await databaseTime(tx)) throw blocked('All three documents must still be valid.');
      if ((await tx.query("SELECT 1 FROM managed_driver_vehicles WHERE plate=$1 AND state='approved' AND actor_id<>$2", [target.plate,value.id])).rows.length)
        throw blocked('This registration is already assigned to another verified account.');
      await tx.query(`UPDATE managed_driver_vehicles SET state='approved',reviewer_id=$2,evidence_ref=$3,
        licence_until=$4,registration_until=$5,insurance_until=$6,valid_until=$7,revision=revision+1 WHERE actor_id=$1`,
      [value.id,actor.id,value.evidence,value.licence,value.registration,value.insurance,limit]);
    } else {
      await tx.query('UPDATE managed_driver_vehicles SET state=$2,reviewer_id=$3,revision=revision+1 WHERE actor_id=$1',
        [value.id,value.decision,actor.id]);
      if (value.decision === 'revoked') {
        const trips = (await tx.query<{ id: string }>("SELECT id FROM managed_trips WHERE driver_id=$1 AND state IN ('published','active')", [value.id])).rows;
        for (const trip of trips) await cancelManagedTrip(tx, trip.id);
      }
    }
    await audit(tx,actor.id,'managed_verification_' + value.decision,value.id,value.decision === 'approved' ? value.evidence : value.reason);
    return { id: value.id };
  }
  async addPoint(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'operations_admin');
    const value = z.object({ label: z.string().trim().min(4).max(120), point: punePoint, evidence: z.string().trim().min(4).max(100),
      expiry: z.iso.date() }).strict().parse(payload);
    const expiry = new Date(value.expiry + 'T23:59:59+05:30');
    if (expiry <= await databaseTime(tx)) throw blocked('Choose a future approval expiry.');
    const id = randomUUID();
    await tx.query(`INSERT INTO meeting_points(id,label,lon,lat,vetted_at,evidence_ref,approved_until)
      VALUES ($1,$2,$3,$4,clock_timestamp(),$5,$6)`, [id,value.label,...value.point,value.evidence,expiry]);
    await audit(tx,actor.id,'managed_meeting_point_added',id,value.evidence);
    return { id };
  }
  async availability(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'operations_admin');
    const body = z.object({ open: z.boolean(), reference: z.string().trim().min(10).max(200) }).strict().parse(payload);
    if (body.open) {
      const count = (await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM meeting_points WHERE vetted_at<=clock_timestamp() AND approved_until>clock_timestamp()")).rows[0].n;
      const support = (await tx.query('SELECT open FROM support_policy WHERE singleton')).rows[0];
      if (count < 2 || !support.open) throw blocked('Approve at least two meeting points and open staffed safety intake first.');
    }
    await tx.query('UPDATE managed_market_policy SET open=$1 WHERE singleton', [body.open]);
    await audit(tx,actor.id,'managed_market_' + (body.open ? 'opened' : 'closed'),null,body.reference);
    return { open: body.open };
  }
}
