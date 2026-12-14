import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import type { Database, DatabaseQuery } from './db.ts';
import { DomainError } from './market.ts';

export const reportInput = z.object({
  category: z.enum(['unsafe-driving','harassment','wrong-vehicle','other']),
  summary: z.string().trim().min(12).max(1000),
  bookingId: z.uuid().optional(),
  managedBookingId: z.uuid().optional(),
}).strict().refine(value => !value.bookingId || !value.managedBookingId, 'Choose one booking reference.');
const reasonInput = z.string().trim().min(8).max(300);

export class SafetyOperations {
  constructor(private readonly db: Database) {}

  async allowed(actor: Actor, role: 'operations_admin' | 'safety_reviewer', db: DatabaseQuery = this.db) {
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
      const previous = (await tx.query<{ id: string; category: string; summary: string; booking_id: string | null; managed_booking_id: string | null }>(`
        SELECT id,category,summary,booking_id,managed_booking_id FROM safety_reports WHERE reporter_id=$1 AND request_key=$2`, [actor.id, key])).rows[0];
      if (previous) {
        if (previous.category !== value.category || previous.summary !== value.summary || previous.booking_id !== (value.bookingId || null) ||
            previous.managed_booking_id !== (value.managedBookingId || null))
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
      const id = randomUUID();
      await tx.query('INSERT INTO safety_reports(id,reporter_id,request_key,booking_id,managed_booking_id,category,summary) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, actor.id, key, value.bookingId || null, value.managedBookingId || null, value.category, value.summary]);
      await tx.query('INSERT INTO outbox(id,type,payload) VALUES ($1,$2,$3)',
        [randomUUID(), 'SafetyReportCreated', JSON.stringify({ reportId: id })]);
      return { id };
    });
  }

  async mine(actor: Actor) {
    return (await this.db.query(`SELECT id,category,created_at,closed_at FROM safety_reports WHERE reporter_id=$1
      ORDER BY created_at DESC,id LIMIT 20`, [actor.id])).rows;
  }

  private async requireRole(actor: Actor, role: 'operations_admin' | 'safety_reviewer', db: DatabaseQuery = this.db) {
    if (!await this.allowed(actor, role, db))
      throw new DomainError(403, 'FORBIDDEN', 'This action requires an approved staff role and multi-factor authentication.');
  }

  async queue(actor: Actor) {
    await this.requireRole(actor, 'safety_reviewer');
    return (await this.db.query(`SELECT id,category,summary,booking_id,managed_booking_id,created_at FROM safety_reports
      WHERE closed_at IS NULL ORDER BY created_at,id LIMIT 50`)).rows;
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
      // Coordinate support and marketplace changes with trip commands and point approvals.
      await tx.query('SELECT id FROM market_lock WHERE id=1 FOR UPDATE');
      if (!open && (await tx.query('UPDATE managed_market_policy SET open=false WHERE singleton AND open RETURNING open')).rows.length)
        await this.audit(tx, actor.id, 'managed_market_closed', null, 'Staffed safety intake closed: ' + reason);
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
