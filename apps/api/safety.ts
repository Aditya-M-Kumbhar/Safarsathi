import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database, DatabaseQuery } from './db.ts';
import { DomainError } from './market.ts';
import { cancelManagedTrip } from './drivers.ts';

export const reportInput = z.object({
  category: z.enum(['unsafe-driving','harassment','wrong-vehicle','other']),
  summary: z.string().trim().min(12).max(1000),
  bookingId: z.uuid().optional(),
  managedBookingId: z.uuid().optional(),
  managedTripId:z.uuid().optional(),
}).strict().refine(value => Number(!!value.bookingId)+Number(!!value.managedBookingId)+Number(!!value.managedTripId)<=1, 'Choose one ride or booking reference.');
const reasonInput = z.string().trim().min(8).max(300);

export class SafetyOperations {
  constructor(private readonly db: Database) {}

  async allowed(actor: Actor, role: 'operations_admin' | 'safety_reviewer', db: DatabaseQuery = this.db) {
    if (actor.owner) return true;
    if (actor.assurance !== 'aal2') return false;
    return !!(await db.query(`SELECT r.account_id FROM platform_roles r JOIN managed_accounts a ON a.id=r.account_id
      WHERE a.state='active' AND r.account_id=$1 AND r.role=$2`, [actor.id, role])).rows.length;
  }

  async settings(actor?: Actor | null) {
    const open = (await this.db.query('SELECT open FROM support_policy WHERE singleton')).rows[0].open === true;
    return { open, canReview: actor ? await this.allowed(actor, 'safety_reviewer') : false,
      canConfigure: actor ? await this.allowed(actor, 'operations_admin') : false };
  }

  async submit(actor: Actor, key: string, input: unknown) {
    const value = reportInput.parse(input);
    return this.db.transaction(async tx => {
      await tx.query('SELECT id FROM people WHERE id=$1 FOR UPDATE', [actor.id]);
      const previous = (await tx.query<{ id: string; category: string; summary: string; booking_id: string | null; managed_booking_id: string | null;managed_trip_id:string|null }>(`
        SELECT id,category,summary,booking_id,managed_booking_id,managed_trip_id FROM safety_reports WHERE reporter_id=$1 AND request_key=$2`, [actor.id, key])).rows[0];
      if (previous) {
        if (previous.category !== value.category || previous.summary !== value.summary || previous.booking_id !== (value.bookingId || null) ||
            previous.managed_booking_id !== (value.managedBookingId || null)||previous.managed_trip_id!==(value.managedTripId||null))
          throw new DomainError(409, 'CONFLICT', 'This report key was already used with different details.');
        return { id: previous.id };
      }
      const policy = (await tx.query('SELECT open FROM support_policy WHERE singleton FOR SHARE')).rows[0];
      if (!policy.open) throw new DomainError(503, 'REPORTING_UNAVAILABLE', 'In-app reporting is unavailable in this environment.');
      const recent = (await tx.query('SELECT count(*)::int AS total FROM safety_reports WHERE reporter_id=$1 AND created_at>clock_timestamp()-interval \'1 hour\'', [actor.id])).rows[0];
      if (Number(recent.total) >= 5) throw new DomainError(429, 'REPORT_LIMIT', 'You’ve reached the current report limit. Try again later.');
      if (value.bookingId && !(await tx.query(`SELECT b.id FROM bookings b JOIN rides r ON r.id=b.ride_id
        WHERE b.id=$1 AND (b.actor_id=$2 OR r.driver_id=$2)`, [value.bookingId, actor.id])).rows.length)
        throw new DomainError(404, 'NOT_FOUND', 'This booking is unavailable.');
      if (value.managedBookingId && !(await tx.query(`SELECT b.id FROM managed_trip_bookings b JOIN managed_trips t ON t.id=b.trip_id
        WHERE b.id=$1 AND (b.passenger_id=$2 OR t.driver_id=$2)`, [value.managedBookingId,actor.id])).rows.length)
        throw new DomainError(404,'NOT_FOUND','This booking is unavailable.');
      if(value.managedTripId&&!(await tx.query(`SELECT t.id FROM managed_trips t WHERE t.id=$1 AND (t.driver_id=$2 OR EXISTS
        (SELECT 1 FROM managed_trip_bookings b WHERE b.trip_id=t.id AND b.passenger_id=$2))`,[value.managedTripId,actor.id])).rows.length)
        throw new DomainError(404,'NOT_FOUND','This ride is unavailable.');
      const id = randomUUID();
      await tx.query('INSERT INTO safety_reports(id,reporter_id,request_key,booking_id,managed_booking_id,managed_trip_id,category,summary) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, actor.id, key, value.bookingId || null, value.managedBookingId || null,value.managedTripId||null, value.category, value.summary]);
      await tx.query('INSERT INTO outbox(id,type,payload) VALUES ($1,$2,$3)',
        [randomUUID(), 'SafetyReportCreated', JSON.stringify({ reportId: id })]);
      return { id };
    });
  }

  async mine(actor: Actor) {
    return (await this.db.query(`SELECT r.id,r.category,r.created_at,r.closed_at,e.id AS evidence_id,e.state AS evidence_state,
      p.label AS pickup,d.label AS dropoff FROM safety_reports r LEFT JOIN safety_report_evidence e ON e.report_id=r.id
      LEFT JOIN managed_trip_bookings b ON b.id=r.managed_booking_id LEFT JOIN managed_trips t ON t.id=COALESCE(r.managed_trip_id,b.trip_id)
      LEFT JOIN meeting_points p ON p.id=t.pickup_id LEFT JOIN meeting_points d ON d.id=t.dropoff_id
      WHERE r.reporter_id=$1 ORDER BY r.created_at DESC,r.id LIMIT 50`, [actor.id])).rows;
  }

  private async requireRole(actor: Actor, role: 'operations_admin' | 'safety_reviewer', db: DatabaseQuery = this.db) {
    if (!await this.allowed(actor, role, db))
      throw new DomainError(403, 'FORBIDDEN', 'This action requires an approved staff role and multi-factor authentication.');
  }

  async queue(actor: Actor,rawStatus:unknown='open',rawPage:unknown=0) {
    await this.requireRole(actor, 'safety_reviewer');
    const status=z.enum(['open','reviewed','all']).parse(rawStatus),page=z.coerce.number().int().min(0).max(10000).parse(rawPage);
    return (await this.db.query(`SELECT r.id,r.category,r.summary,r.booking_id,r.managed_booking_id,r.created_at,r.closed_at,
      reporter.name AS reporter,t.id AS managed_trip_id,driver.name AS driver_name,t.driver_id,a.driver_suspended,p.label AS pickup,d.label AS dropoff,e.id AS evidence_id,e.state AS evidence_state
      FROM safety_reports r JOIN people reporter ON reporter.id=r.reporter_id LEFT JOIN managed_trip_bookings b ON b.id=r.managed_booking_id
      LEFT JOIN managed_trips t ON t.id=COALESCE(r.managed_trip_id,b.trip_id) LEFT JOIN people driver ON driver.id=t.driver_id LEFT JOIN managed_accounts a ON a.id=t.driver_id
      LEFT JOIN meeting_points p ON p.id=t.pickup_id LEFT JOIN meeting_points d ON d.id=t.dropoff_id LEFT JOIN safety_report_evidence e ON e.report_id=r.id
      WHERE ($1='all' OR ($1='open' AND r.closed_at IS NULL) OR ($1='reviewed' AND r.closed_at IS NOT NULL))
      ORDER BY r.created_at DESC,r.id LIMIT 50 OFFSET $2`,[status,page*50])).rows;
  }

  async setDriverAccess(actor:Actor,id:string,input:unknown){
    const {suspended,reason}=z.object({suspended:z.boolean(),reason:reasonInput}).strict().parse(input);
    return this.db.transaction(async tx=>{
      await this.requireRole(actor,'operations_admin',tx);
      await tx.query('SELECT id FROM market_lock WHERE id=1 FOR UPDATE');
      const report=(await tx.query<{driver_id:string}>(`SELECT t.driver_id FROM safety_reports r LEFT JOIN managed_trip_bookings b ON b.id=r.managed_booking_id
        JOIN managed_trips t ON t.id=COALESCE(r.managed_trip_id,b.trip_id) WHERE r.id=$1`,[id])).rows[0];
      if(!report)throw new DomainError(404,'NOT_FOUND','This concern has no associated driver.');
      const changed=await tx.query('UPDATE managed_accounts SET driver_suspended=$2 WHERE id=$1 AND driver_suspended<>$2 RETURNING id',[report.driver_id,suspended]);
      if(changed.rows.length){
        if(suspended){const trips=await tx.query<{id:string}>("SELECT id FROM managed_trips WHERE driver_id=$1 AND state='published' ORDER BY id FOR UPDATE",[report.driver_id]);for(const trip of trips.rows)await cancelManagedTrip(tx,trip.id,true);}
        await this.audit(tx,actor.id,suspended?'driver_access_suspended':'driver_access_restored',report.driver_id,`Report ${id}: ${reason}`);
      }
      return {suspended};
    });
  }

  async close(actor: Actor, id: string, input: unknown) {
    const { reason } = z.object({ reason: reasonInput }).strict().parse(input);
    return this.db.transaction(async tx => {
      await this.requireRole(actor, 'safety_reviewer', tx);
      if (!(await tx.query(`UPDATE safety_reports SET closed_at=clock_timestamp(),reviewer_id=$2
        WHERE id=$1 AND closed_at IS NULL RETURNING id`, [id, actor.id])).rows.length) {
        throw new DomainError(404, 'NOT_FOUND', 'This open report is unavailable.');
      }
      await this.audit(tx, actor.id, 'safety_report_closed', id, reason);
      return { id };
    });
  }

  async setAvailability(actor: Actor, input: unknown) {
    const { open, reason } = z.object({ open: z.boolean(), reason: reasonInput }).strict().parse(input);
    return this.db.transaction(async tx => {
      await this.requireRole(actor, 'operations_admin', tx);
      if ((await tx.query('UPDATE support_policy SET open=$1 WHERE singleton AND open<>$1 RETURNING open', [open])).rows.length)
        await this.audit(tx, actor.id, open ? 'support_opened' : 'support_closed', null, reason);
      return { open };
    });
  }

  private async audit(db: DatabaseQuery, actorId: string, action: string, subjectId: string | null, reason: string) {
    await db.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES ($1,$2,$3,$4,$5)',
      [randomUUID(), actorId, action, subjectId, reason]);
  }
}
