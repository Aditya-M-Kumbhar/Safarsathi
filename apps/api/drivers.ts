import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../../packages/contracts/index.ts';
import { vehicleInput, verificationDecision, type ManagedVehicle } from '../../packages/contracts/managed.ts';
import { wgs84 } from '../../packages/contracts/road.ts';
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
export async function cancelManagedTrip(tx: DatabaseQuery, trip: string, notifyDriver = false) {
  const { rows: [cancelled] } = await tx.query<{ driver_id: string }>(
    "UPDATE managed_trips SET state='cancelled' WHERE id=$1 RETURNING driver_id", [trip]);
  const affected = (await tx.query<{ passenger_id: string }>(`UPDATE managed_trip_bookings SET state='cancelled'
    WHERE trip_id=$1 AND state IN ('pending','confirmed') RETURNING passenger_id`, [trip])).rows;
  await tx.query('DELETE FROM managed_trip_location WHERE trip_id=$1', [trip]);
  const recipients = affected.map(row => row.passenger_id);
  if (notifyDriver && cancelled) recipients.push(cancelled.driver_id);
  await managedEvent(tx, 'ManagedTripCancelled', trip, recipients);
}

export class DriverOperations {
  constructor(private readonly db: Database) {}
  async authorized(actor: Actor | null, role: Role, db: DatabaseQuery = this.db) {
    if (actor?.owner) return true;
    return Boolean(actor?.assurance === 'aal2' && (await db.query(
      `SELECT 1 FROM platform_roles JOIN managed_accounts a ON a.id=account_id
       WHERE account_id=$1 AND role=$2 AND a.state='active'`, [actor.id, role])).rows.length);
  }
  private async requireRole(tx: DatabaseQuery, actor: Actor, role: Role) {
    if (!await this.authorized(actor, role, tx)) throw forbidden();
  }
  async settings(actor: Actor | null) {
    const policy=(await this.db.query('SELECT open FROM managed_market_policy WHERE singleton')).rows[0];
    return { open: policy?.open===true,contributionsOpen:policy?.open===true,
      canReview: await this.authorized(actor, 'vehicle_reviewer'), canOperate: await this.authorized(actor, 'operations_admin') };
  }
  async vehicle(actor: string) {
    return (await this.db.query<ManagedVehicle & Record<string, unknown>>(`SELECT v.actor_id,v.vehicle,v.plate,v.registration_region,v.seat_limit,v.state,v.revision,v.valid_until,v.vehicle_type,v.documents_version,v.licence_name,v.stage_one_passed,a.driver_suspended,
      (SELECT json_agg(json_build_object('revision',f.revision,'comment',f.comment,'sent_at',f.sent_at) ORDER BY f.revision DESC)
       FROM driver_feedback f WHERE f.actor_id=v.actor_id) AS feedback
      FROM managed_driver_vehicles v JOIN managed_accounts a ON a.id=v.actor_id WHERE v.actor_id=$1`, [actor])).rows[0] || null;
  }
  async monitoring(actor:Actor){
    if(!actor.owner)throw forbidden();
    return (await this.db.query(`SELECT to_char(date_trunc('week',recorded_at AT TIME ZONE 'Asia/Kolkata'),'YYYY-MM-DD') AS week,
      model,name_result,face_result,name_verified,face_verified,rc_result,count(*)::int AS n,sum(elapsed_ms)::float8 AS ms
      FROM screening_metrics WHERE recorded_at>=clock_timestamp()-interval '28 days'
      GROUP BY 1,2,3,4,5,6,7 ORDER BY 1 DESC`)).rows;
  }
  async queue(actor: Actor) {
    await this.requireRole(this.db, actor, 'vehicle_reviewer');
    return (await this.db.query(`SELECT v.actor_id,v.vehicle,v.plate,v.registration_region,v.seat_limit,v.state,v.revision,v.valid_until,v.documents_version,v.licence_name,CASE WHEN v.screening='Checking' AND v.screening_started<now()-interval '3 minutes' THEN 'Manual review · Check interrupted' ELSE v.screening END AS screening,p.name
      FROM managed_driver_vehicles v JOIN people p ON p.id=v.actor_id
      ORDER BY (v.state='pending') DESC,(v.state='approved') DESC,v.review_after,v.actor_id`)).rows;
  }
  async submit(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    const value = vehicleInput.parse(payload);
    if (!(await tx.query("SELECT 1 FROM managed_accounts WHERE id=$1 AND state='active'", [actor.id])).rows.length) throw forbidden();
    const current = (await tx.query('SELECT state FROM managed_driver_vehicles WHERE actor_id=$1', [actor.id])).rows[0];
    if (current?.state === 'pending') throw blocked('Your previous submission is still awaiting review.');
    if ((await tx.query(`SELECT 1 FROM managed_trips WHERE driver_id=$1
      AND (state='active' OR (state='published' AND departure>clock_timestamp())) LIMIT 1`, [actor.id])).rows.length)
      throw blocked('Complete or cancel your scheduled rides before updating your vehicle.');
    if (await this.plateUsed(tx,value.plate,value.registrationRegion,actor.id,['approved','pending']))
      throw blocked('This registration is already in use in that region.');
    await tx.query(`INSERT INTO managed_driver_vehicles(actor_id,vehicle,plate,seat_limit,registration_region,state,vehicle_type,licence_name) VALUES ($1,$2,$3,$4,$5,'pending',$6,$7)
      ON CONFLICT (actor_id) DO UPDATE SET vehicle=EXCLUDED.vehicle,plate=EXCLUDED.plate,
      seat_limit=EXCLUDED.seat_limit,registration_region=EXCLUDED.registration_region,state='pending',vehicle_type=EXCLUDED.vehicle_type,revision=managed_driver_vehicles.revision+1,
      licence_name=EXCLUDED.licence_name,screening=NULL,review_after=clock_timestamp(),reviewer_id=NULL,evidence_ref=NULL,licence_until=NULL,
      registration_until=NULL,insurance_until=NULL,valid_until=NULL`, [actor.id,value.vehicle,value.plate,value.seats,value.registrationRegion,value.vehicleType ?? null,value.licenceName??actor.name]);
    return { id: actor.id };
  }
  async review(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'vehicle_reviewer');
    const value = verificationDecision.parse(payload);
    if (!actor.owner || value.id === actor.id) throw forbidden();
    const target = (await tx.query<{ state: string; revision: number; plate: string; registration_region:string; documents_version:number }>(
      'SELECT state,revision,plate,registration_region,documents_version FROM managed_driver_vehicles WHERE actor_id=$1 FOR UPDATE', [value.id])).rows[0];
    if (!target || target.revision !== value.revision || target.state !== (value.decision === 'revoked' ? 'approved' : 'pending'))
      throw blocked('Refresh the verification queue. The submission has changed.');
    const uploaded=(await tx.query("SELECT kind,state FROM driver_documents WHERE actor_id=$1 AND state IN ('ready','uploading')",[value.id])).rows;
    if (uploaded.some(row=>row.state==='uploading') || (target.documents_version>0 && value.documentsVersion!==target.documents_version))
      throw blocked('Refresh the document list before reviewing this submission.');
    if (value.decision==='approved' && uploaded.length && (!value.documentsReviewed || (uploaded.some(row=>row.kind==='aadhaar') && !value.aadhaarVerified)))
      throw blocked('Confirm review of the supplied documents, including official Aadhaar validation if supplied.');
    if(value.decision!=='revoked'&&(value.nameVerified!==undefined||value.faceVerified!==undefined)){
      await tx.query(`UPDATE screening_metrics SET name_verified=$2,face_verified=$3
        WHERE attempt=(SELECT screening_id FROM managed_driver_vehicles WHERE actor_id=$1)`,
        [value.id,value.nameVerified??null,value.faceVerified??null]);
    }
    if (value.decision === 'approved') {
      const limit = new Date([value.licence,value.registration,value.insurance].sort()[0] + 'T23:59:59+05:30');
      if (limit <= await databaseTime(tx)) throw blocked('All three documents must still be valid.');
      if (await this.plateUsed(tx,target.plate,target.registration_region,value.id,['approved']))
        throw blocked('This registration is already assigned to another verified account.');
      await tx.query(`UPDATE managed_driver_vehicles SET state='approved',reviewer_id=$2,evidence_ref=$3,
        licence_until=$4,registration_until=$5,insurance_until=$6,valid_until=$7,revision=revision+1 WHERE actor_id=$1`,
      [value.id,actor.id,value.evidence,value.licence,value.registration,value.insurance,limit]);
      await tx.query(`UPDATE managed_trips SET verification_revision=$2 WHERE driver_id=$1 AND verification_revision=$3
        AND state IN ('published','active')`, [value.id,target.revision+1,target.revision]);
      const beyondExpiry = (await tx.query<{ id: string }>(`SELECT id FROM managed_trips WHERE driver_id=$1
        AND state='published' AND arrival>=$2`, [value.id,limit])).rows;
      for (const trip of beyondExpiry) await cancelManagedTrip(tx, trip.id, true);
    } else {
      await tx.query('UPDATE managed_driver_vehicles SET state=$2,reviewer_id=$3,revision=revision+1 WHERE actor_id=$1',
        [value.id,value.decision,actor.id]);
      if(value.decision==='rejected'){
        const feedback=randomUUID();
        await tx.query('INSERT INTO driver_feedback(id,actor_id,revision,reviewer_id,comment) VALUES($1,$2,$3,$4,$5)',
          [feedback,value.id,value.revision,actor.id,value.reason]);
        await tx.query("INSERT INTO outbox(id,type,payload) VALUES($1,'ManagedDriverReapply',$2)",[feedback,JSON.stringify({feedback})]);
      }
      const trips = (await tx.query<{ id: string }>("SELECT id FROM managed_trips WHERE driver_id=$1 AND state IN ('published','active')", [value.id])).rows;
      for (const trip of trips) await cancelManagedTrip(tx, trip.id, true);
    }
    await audit(tx,actor.id,'managed_verification_' + value.decision,value.id,value.decision === 'approved' ? value.evidence : value.reason);
    return { id: value.id };
  }
  private async plateUsed(tx: DatabaseQuery, plate: string, region: string, actorId: string, states: string[]) {
    const { rows } = await tx.query(`SELECT 1 FROM managed_driver_vehicles WHERE state=ANY($4::text[]) AND actor_id<>$3
      AND translate(plate,' .-','')=translate($1::text,' .-','')
      AND (registration_region=$2 OR registration_region=split_part($2,'-',1) OR $2=split_part(registration_region,'-',1))
      LIMIT 1`, [plate,region,actorId,states]);
    return rows.length>0;
  }
  async addPoint(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'operations_admin');
    const value = z.object({ label: z.string().trim().min(4).max(120), point: wgs84, evidence: z.string().trim().min(4).max(100),
      expiry: z.iso.date() }).strict().parse(payload);
    const expiry = new Date(value.expiry + 'T23:59:59+05:30');
    if (expiry <= await databaseTime(tx)) throw blocked('Choose a future approval expiry.');
    const id = randomUUID();
    await tx.query(`INSERT INTO meeting_points(id,label,lon,lat,vetted_at,evidence_ref,approved_until)
      VALUES ($1,$2,$3,$4,clock_timestamp(),$5,$6)`, [id,value.label,...value.point,value.evidence,expiry]);
    await audit(tx,actor.id,'managed_meeting_point_added',id,value.evidence);
    return { id };
  }
  async retirePoint(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'operations_admin');
    const { id, reason } = z.object({ id: z.uuid(), reason: z.string().trim().min(8).max(200) }).strict().parse(payload);
    const retired = await tx.query(`UPDATE meeting_points SET approved_until=GREATEST(clock_timestamp(),vetted_at+interval '1 microsecond')
      WHERE id=$1 AND vetted_at<clock_timestamp() AND approved_until>clock_timestamp() RETURNING id`, [id]);
    if (!retired.rows.length) throw missing();
    const scheduled = (await tx.query<{ id: string }>(`SELECT id FROM managed_trips WHERE (pickup_id=$1 OR dropoff_id=$1)
      AND state='published' AND departure>=clock_timestamp()-interval '1 hour' ORDER BY id`, [id])).rows;
    for (const trip of scheduled) await cancelManagedTrip(tx, trip.id, true);
    const active = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM managed_trips
      WHERE (pickup_id=$1 OR dropoff_id=$1) AND state='active'`, [id])).rows[0].n;
    await audit(tx, actor.id, 'managed_meeting_point_retired', id, reason);
    return { id, cancelled: scheduled.length, active };
  }

  async availability(tx: DatabaseQuery, actor: Actor, payload: unknown) {
    await this.requireRole(tx, actor, 'operations_admin');
    const body = z.object({ open: z.boolean(), reference: z.string().trim().min(10).max(200) }).strict().parse(payload);
    await tx.query('UPDATE managed_market_policy SET open=$1 WHERE singleton', [body.open]);
    await audit(tx,actor.id,'managed_market_' + (body.open ? 'opened' : 'closed'),null,body.reference);
    return { open: body.open };
  }
}
