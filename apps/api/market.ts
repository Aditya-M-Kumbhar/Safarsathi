import { createCipheriv, createDecipheriv, randomBytes, createHash, createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type Actor, type Ride, rideInput, searchInput, communityInput } from '../../packages/contracts/index.ts';
import { places, fixtureEdges, passenger, driver, community } from '../../packages/test-fixtures/index.ts';
import { shortestPath } from '../../packages/geo/index.ts';
import { scheduledDates } from '../../packages/geo/schedules.ts';
import { roadDraftInput } from '../../packages/contracts/road.ts';
import { availableSeats, projectOrdered, stopTimes, type Segment } from '../../packages/matching/index.ts';
import type { Database, DatabaseQuery } from './db.ts';

type Row = Record<string, unknown>;
type Trip = Row & { id: string; driver_id: string; driver: string; origin: string; destination: string; departure: Date; arrival: Date;
  series_id: string | null;
  path: string[]; times: number[]; status: string; seats: number };
type Candidate = { pickup: number; dropoff: number; pickupAt: string; dropoffAt: string; available: number };
type Offer = Row & { id: string; ride_id: string; actor_id: string; driver_id: string; expires: Date; status: string;
  pickup_at: Date; dropoff_at: Date; pickup: number; dropoff: number; seats: number; driver_ok: boolean; booking_id: string | null };

const visible = `(r.public OR r.driver_id=$1 OR EXISTS (
  SELECT 1 FROM ride_scopes s JOIN memberships m ON m.community_id=s.community_id
  WHERE s.ride_id=r.id AND m.actor_id=$1 AND m.status='approved'))`;
const rideSelect = 'SELECT r.*, p.name AS driver FROM rides r JOIN people p ON p.id=r.driver_id';
const overlap = `SELECT 1 FROM rides WHERE driver_id=$1 AND status='published' AND departure<$3 AND arrival>$2
  UNION ALL SELECT 1 FROM bookings WHERE actor_id=$1 AND status='confirmed' AND pickup_at<$3 AND dropoff_at>$2 LIMIT 1`;

export class DomainError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
function invalid(message: string): never { throw new DomainError(400, 'INVALID_INPUT', message); }
function denied(): never { throw new DomainError(403, 'FORBIDDEN', 'You do not have permission for this action.'); }
function missing(): never { throw new DomainError(404, 'NOT_FOUND', 'This item is unavailable.'); }
function conflict(message: string): never { throw new DomainError(409, 'CONFLICT', message); }
function safeTrip(trip: Trip): Ride {
  return { id: trip.id, driverId: trip.driver_id, driver: trip.driver, origin: trip.origin, destination: trip.destination,
    departure: trip.departure.toISOString(), arrival: trip.arrival.toISOString(), seats: trip.seats, path: trip.path, status: trip.status,
    ...(trip.series_id ? { seriesId: trip.series_id } : {}) };
}

async function now(db: DatabaseQuery) {
  return (await db.query<{ time: Date }>('SELECT clock_timestamp() AS time')).rows[0].time;
}
async function event(db: DatabaseQuery, type: string, payload: Row) {
  await db.query('INSERT INTO outbox(id,type,payload) VALUES ($1,$2,$3)', [randomUUID(), type, JSON.stringify(payload)]);
}

export class Market {
  constructor(private db: Database, private inviteKey: string) {}

  async seed() {
    await this.db.transaction(async tx => {
      await tx.query('SELECT id FROM market_lock WHERE id=1 FOR UPDATE');
      await tx.query(`INSERT INTO people(id,name,verified) VALUES ($1,'Aarav Mehta',false),($2,'Mira Deshpande',true),
        ('10000000-0000-4000-8000-000000000003','Rohan Patil',true) ON CONFLICT DO NOTHING`, [passenger, driver]);
      await tx.query(`INSERT INTO communities VALUES
        ($1,'Pune Campus Commuters','Campus','A shared commute group for students traveling across Pune.'),
        ('20000000-0000-4000-8000-000000000002','Hinjawadi Work Circle','Workplace','Find colleagues to share weekday commutes to the IT park.'),
        ('20000000-0000-4000-8000-000000000003','West Pune Neighbours','Neighbourhood','A local group for sharing everyday journeys across west Pune.')
        ON CONFLICT DO NOTHING`, [community]);
      await tx.query("INSERT INTO memberships VALUES ($1,$2,'owner','approved') ON CONFLICT DO NOTHING", [community, driver]);
      const existing = await tx.query("SELECT 1 FROM rides WHERE driver_id=$1 AND departure>clock_timestamp() AND status='published' LIMIT 1", [driver]);
      if (existing.rows.length) return;
      const time = await now(tx);
      await this.insertRide(tx, driver, { origin: 'wakad', destination: 'station',
        departure: new Date(time.getTime() + 2 * 3600000).toISOString(), seats: 3, public: true, communities: [community] });
      await this.insertRide(tx, '10000000-0000-4000-8000-000000000003', { origin: 'hinjawadi', destination: 'station',
        departure: new Date(time.getTime() + 4 * 3600000).toISOString(), seats: 2, public: true, communities: [] });
    });
  }

  async actor(id: string): Promise<Actor> {
    const actor = (await this.db.query<Actor & Row>('SELECT * FROM people WHERE id=$1', [id])).rows[0];
    if (!actor) throw new DomainError(401, 'SIGN_IN_REQUIRED', 'Choose a local fixture profile to continue.');
    return actor;
  }

  async previousCommand<T>(actor: Actor, key: string, action: string, payload: unknown): Promise<T | undefined> {
    const hash = createHash('sha256').update(JSON.stringify({ action, payload })).digest('hex');
    return this.loadCommand<T>(this.db,actor.id,key,hash);
  }

  private async loadCommand<T>(db: DatabaseQuery, actor: string, key: string, hash: string): Promise<T | undefined> {
    const previous = (await db.query('SELECT hash,result FROM commands WHERE actor_id=$1 AND key=$2', [actor,key])).rows[0];
    if (!previous) return undefined;
    if (previous.hash !== hash) conflict('This command key was already used with different details.');
    return previous.result as T;
  }

  async mutate<T>(actor: Actor, key: string, action: string, payload: unknown, run: (tx: DatabaseQuery) => Promise<T>): Promise<T> {
    const hash = createHash('sha256').update(JSON.stringify({ action, payload })).digest('hex');
    return this.db.transaction(async tx => {
      // Serializes this local market's workflows, including invitation use and cross-ride time checks.
      await tx.query('SELECT id FROM market_lock WHERE id=1 FOR UPDATE');
      const previous = await this.loadCommand<T>(tx,actor.id,key,hash);
      if (previous !== undefined) return previous;
      const result = await run(tx);
      await tx.query('INSERT INTO commands VALUES ($1,$2,$3,$4)', [actor.id, key, hash, JSON.stringify(result)]);
      return result;
    });
  }

  async communities(actorId?: string) {
    return (await this.db.query(`SELECT c.id,c.name,c.category,c.description, m.role, m.status FROM communities c
      LEFT JOIN memberships m ON m.community_id=c.id AND m.actor_id=$1 ORDER BY c.name`, [actorId || null])).rows;
  }

  private proofKey(){return createHmac('sha256',this.inviteKey).update('community-proof-v1').digest();}
  async proof(actor:Actor,id:string,member:string){
    if(!actor.owner)await this.requireRole(this.db,actor.id,id,['owner','administrator','moderator']);
    const row=(await this.db.query<{sealed:string}>('SELECT sealed FROM community_proofs WHERE community_id=$1 AND actor_id=$2',[id,member])).rows[0];
    if(!row)return null;
    const data=Buffer.from(row.sealed,'base64');
    const cipher=createDecipheriv('aes-256-gcm',this.proofKey(),data.subarray(0,12));
    cipher.setAAD(Buffer.from(id+member));
    cipher.setAuthTag(data.subarray(-16));
    await this.db.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES($1,$2,$3,$4,$5)',[randomUUID(),actor.id,'membership_proof_read',member,id]);
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(12,-16)),cipher.final()]).toString());
  }

  async members(actorId: string, communityId: string, platformOwner=false) {
    if(!platformOwner)await this.requireRole(this.db, actorId, communityId, ['owner','administrator','moderator']);
    return (await this.db.query(`SELECT p.id,p.name,m.status,m.role,EXISTS(SELECT FROM community_proofs f WHERE f.community_id=m.community_id AND f.actor_id=m.actor_id) AS proof FROM memberships m JOIN people p ON p.id=m.actor_id
      WHERE m.community_id=$1 ORDER BY p.name`, [communityId])).rows;
  }

  async invitations(actorId: string, communityId: string) {
    await this.requireRole(this.db, actorId, communityId, ['owner','administrator']);
    return (await this.db.query(`SELECT id, expires, remaining, revoked FROM invites
      WHERE community_id=$1 ORDER BY expires DESC, id LIMIT 100`, [communityId])).rows;
  }

  async roadDrafts(actorId: string) {
    return (await this.db.query(`SELECT id,origin,destination,departure,seats
      FROM road_drafts WHERE actor_id=$1 ORDER BY created_at DESC, id LIMIT 25`, [actorId])).rows;
  }

  async command(actor: Actor, key: string, action: string, payload: unknown) {
    const result = await this.mutate(actor, key, action, payload, async tx => {
      switch (action) {
        case 'road-draft/create': {
          const value = roadDraftInput.parse(payload);
          const departure = new Date(value.departure);
          const clock = await now(tx);
          if (departure <= clock || departure.getTime() > clock.getTime() + 30 * 86400000)
            invalid('Choose a departure within the next 30 days.');
          const count = (await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM road_drafts WHERE actor_id=$1', [actor.id])).rows[0].total;
          if (count >= 25) conflict('Remove an older journey draft before saving another.');
          const id = randomUUID();
          await tx.query('INSERT INTO road_drafts(id,actor_id,origin,destination,departure,seats) VALUES ($1,$2,$3,$4,$5,$6)',
            [id, actor.id, JSON.stringify(value.origin), JSON.stringify(value.destination), departure, value.seats]);
          return { id };
        }
        case 'road-draft/remove': {
          const { id } = z.object({ id: z.uuid() }).strict().parse(payload);
          if (!(await tx.query('DELETE FROM road_drafts WHERE id=$1 AND actor_id=$2 RETURNING id', [id, actor.id])).rows.length) missing();
          return { id };
        }
        case 'community/create': {
          const value = communityInput.parse(payload);
          if ((await tx.query('SELECT 1 FROM communities WHERE lower(name)=lower($1)', [value.name])).rows.length)
            conflict('A community already has that name.');
          const id = randomUUID();
          await tx.query('INSERT INTO communities VALUES ($1,$2,$3,$4)', [id, value.name, value.category, value.description]);
          await tx.query("INSERT INTO memberships VALUES ($1,$2,'owner','approved')", [id, actor.id]);
          return { id };
        }
        case 'community/join':
        case 'community/approve':
        case 'community/reject':
        case 'community/invite': {
          const fields = z.object({ proof:z.object({code:z.string().trim().max(100),image:z.string().max(700000).regex(/^(?:data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*)?$/)}).refine(x=>x.code||x.image).optional(), id: z.uuid(), member: z.uuid().optional(), uses: z.number().int().min(1).max(20).optional() }).strict().parse(payload);
          const id = fields.id;
          if (!(await tx.query('SELECT 1 FROM communities WHERE id=$1', [id])).rows.length) missing();
          if (action === 'community/join') {
            if ((await this.member(tx, actor.id, id))?.status === 'suspended') denied();
            const added=await tx.query("INSERT INTO memberships VALUES ($1,$2,'member','pending') ON CONFLICT DO NOTHING RETURNING actor_id", [id, actor.id]);
            if(fields.proof&&added.rows.length){
              const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.proofKey(),iv);
              cipher.setAAD(Buffer.from(id+actor.id));
              const sealed=Buffer.concat([iv,cipher.update(JSON.stringify(fields.proof)),cipher.final(),cipher.getAuthTag()]);
              await tx.query('INSERT INTO community_proofs(community_id,actor_id,sealed) VALUES($1,$2,$3)',[id,actor.id,sealed.toString('base64')]);
            }
            return { id };
          }
          if(!actor.owner||action==='community/invite')await this.requireRole(tx, actor.id, id, action === 'community/invite' ? ['owner','administrator'] : ['owner','administrator','moderator']);
          if (action === 'community/approve' || action === 'community/reject') {
            if (!fields.member) invalid('Choose a membership request.');
            const sql = action === 'community/approve'
              ? "UPDATE memberships SET status='approved' WHERE community_id=$1 AND actor_id=$2 AND status='pending' RETURNING actor_id"
              : "DELETE FROM memberships WHERE community_id=$1 AND actor_id=$2 AND status='pending' RETURNING actor_id";
            const result = await tx.query(sql, [id, fields.member]);
            if (!result.rows.length) missing();
            await event(tx, action === 'community/approve' ? 'CommunityMembershipApproved' : 'CommunityMembershipRejected',
              { communityId: id, actorId: fields.member });
            return { id };
          }
          const inviteId = randomUUID();
          const code = this.inviteCode(inviteId);
          await tx.query("INSERT INTO invites VALUES ($1,$2,$3,clock_timestamp()+interval '7 days',$4,false)", [inviteId, id, this.digest(code), fields.uses ?? 1]);
          return { id: inviteId };
        }
        case 'community/leave': {
          const { id } = z.object({ id: z.uuid() }).strict().parse(payload);
          const membership = await this.member(tx, actor.id, id);
          if (!membership || membership.status === 'suspended') denied();
          if (membership.role === 'owner') conflict('Transfer ownership before leaving this community.');
          await tx.query('DELETE FROM memberships WHERE actor_id=$1 AND community_id=$2', [actor.id, id]);
          return { id };
        }
        case 'community/role':
        case 'community/suspend':
        case 'community/restore':
        case 'community/transfer-owner': {
          const fields = z.object({ id: z.uuid(), member: z.uuid(),
            role: z.enum(['member','moderator','administrator']).optional() }).strict().parse(payload);
          return this.updateMembership(tx, actor, action, fields);
        }
        case 'invite/revoke': {
          const { id } = z.object({ id: z.uuid() }).strict().parse(payload);
          const invite = (await tx.query<{ community_id: string }>('SELECT community_id FROM invites WHERE id=$1', [id])).rows[0];
          if (!invite) missing();
          await this.requireRole(tx, actor.id, invite.community_id, ['owner','administrator']);
          await tx.query('UPDATE invites SET revoked=true WHERE id=$1', [id]);
          await event(tx, 'InviteRevoked', { invitationId: id, communityId: invite.community_id });
          return { id };
        }
        case 'invite/redeem': {
          const { code } = z.object({ code: z.string().trim().regex(/^[A-Za-z0-9_-]{24}$/) }).strict().parse(payload);
          const invite = (await tx.query<{ id: string; community_id: string; remaining: number }>(
            'SELECT id,community_id,remaining FROM invites WHERE digest=$1 AND expires>clock_timestamp() AND NOT revoked', [this.digest(code)])).rows[0];
          if (!invite) missing();
          const id = invite.community_id;
          const membership = (await tx.query('SELECT status FROM memberships WHERE community_id=$1 AND actor_id=$2', [id, actor.id])).rows[0];
          if (membership?.status === 'approved') return { id };
          if (membership?.status === 'suspended') missing();
          if (!invite.remaining) missing();
          await tx.query("INSERT INTO memberships VALUES ($1,$2,'member','approved') ON CONFLICT (community_id,actor_id) DO UPDATE SET status='approved'", [id, actor.id]);
          await tx.query('UPDATE invites SET remaining=remaining-1 WHERE id=$1', [invite.id]);
          await event(tx, 'InviteRedeemed', { communityId: id, actorId: actor.id });
          return { id };
        }
        case 'ride/publish':
          if (!actor.verified) denied();
          return this.publish(tx, actor.id, rideInput.parse(payload));
        case 'ride/request':
          return this.request(tx, actor.id, z.object({ id: z.uuid(), origin: z.string(), destination: z.string(), seats: z.number().int().min(1).max(6), pickupAt: z.iso.datetime() }).strict().parse(payload));
        case 'offer/accept':
        case 'offer/decline':
          return this.resolve(tx, actor.id, z.object({ id: z.uuid() }).strict().parse(payload).id, action === 'offer/accept');
        case 'ride/cancel':
        case 'booking/cancel':
          return this.cancel(tx, actor.id, z.object({ id: z.uuid() }).strict().parse(payload).id, action === 'ride/cancel');
        default: return missing();
      }
    });
    return action === 'community/invite' ? { ...result, code: this.inviteCode(result.id) } : result;
  }

  private inviteCode(id: string) { return createHmac('sha256', this.inviteKey).update('invitation:' + id).digest().subarray(0, 18).toString('base64url'); }

  private digest(code: string) { return createHmac('sha256', this.inviteKey).update(code).digest('hex'); }

  async previewInvite(payload: unknown) {
    const { code } = z.object({ code: z.string().trim().regex(/^[A-Za-z0-9_-]{24}$/) }).strict().parse(payload);
    const result = (await this.db.query(`SELECT c.name,i.expires FROM invites i JOIN communities c ON c.id=i.community_id
      WHERE i.digest=$1 AND i.expires>clock_timestamp() AND NOT i.revoked AND i.remaining>0`, [this.digest(code)])).rows[0];
    return result ?? missing();
  }

  private async member(db: DatabaseQuery, actor: string, id: string) {
    return (await db.query<{ role: string; status: string }>('SELECT role,status FROM memberships WHERE actor_id=$1 AND community_id=$2', [actor, id])).rows[0];
  }

  private async requireRole(db: DatabaseQuery, actor: string, id: string, roles: string[]) {
    const membership = await this.member(db, actor, id);
    if (!membership || membership.status !== 'approved' || !roles.includes(membership.role)) denied();
  }

  private async updateMembership(db: DatabaseQuery, actor: Actor, action: string,
    fields: { id: string; member: string; role?: 'member' | 'moderator' | 'administrator' }) {
    const { id, member, role } = fields;
    if(!actor.owner||!['community/suspend','community/restore'].includes(action))await this.requireRole(db, actor.id, id, ['owner']);
    const target = await this.member(db, member, id);
    if (actor.id === member || !target || target.role === 'owner') denied();
    if (action === 'community/transfer-owner') {
      if ((!actor.owner && actor.assurance && actor.assurance !== 'aal2') || target.status !== 'approved') denied();
      await db.query("UPDATE memberships SET role='administrator' WHERE actor_id=$1 AND community_id=$2", [actor.id, id]);
      await db.query("UPDATE memberships SET role='owner' WHERE actor_id=$1 AND community_id=$2", [member, id]);
    } else if (action === 'community/role') {
      if (!role || target.status !== 'approved') denied();
      await db.query('UPDATE memberships SET role=$3 WHERE actor_id=$1 AND community_id=$2', [member, id, role]);
    } else {
      const restoring = action === 'community/restore';
      if (target.status !== (restoring ? 'suspended' : 'approved')) denied();
      await db.query('UPDATE memberships SET status=$3 WHERE actor_id=$1 AND community_id=$2', [member, id, restoring ? 'approved' : 'suspended']);
    }
    await db.query('INSERT INTO operational_audit(id,actor_id,action,subject_id,reason) VALUES ($1,$2,$3,$4,$5)',
      [randomUUID(), actor.id, action, member, 'Community ' + id]);
    return { id };
  }

  private async publish(db: DatabaseQuery, actorId: string, value: z.infer<typeof rideInput>) {
    if (!value.repeat) return { id: await this.insertRide(db, actorId, value) };
    const schedule = scheduledDates(new Date(value.departure), value.repeat.until, value.repeat.days);
    if (!schedule?.length) invalid('Include the first departure’s weekday and an end date within 30 days.');
    const seriesId = randomUUID();
    await db.query('INSERT INTO ride_series(id,driver_id,timezone,weekdays,first_day,end_day) VALUES ($1,$2,$3,$4,$5,$6)',
      [seriesId, actorId, 'Asia/Kolkata', JSON.stringify([...new Set(value.repeat.days)].sort()), schedule[0].day, value.repeat.until]);
    const ids: string[] = [];
    for (const occurrence of schedule) {
      try { ids.push(await this.insertRide(db, actorId, { ...value, departure: occurrence.departure }, { id: seriesId, day: occurrence.day })); }
      catch (error) {
        if (error instanceof DomainError && error.status === 409) conflict('This schedule overlaps another ride on ' + occurrence.day + '.');
        throw error;
      }
    }
    return { id: ids[0], seriesId, count: ids.length };
  }

  private async insertRide(db: DatabaseQuery, actorId: string, value: z.infer<typeof rideInput>, series?: { id: string; day: string }) {
    const path = shortestPath(fixtureEdges, value.origin, value.destination);
    if (!path) invalid('Choose two connected fixture stops.');
    const departure = new Date(value.departure);
    const clock = await now(db);
    if (departure <= clock || departure.getTime() > clock.getTime() + 30 * 86400000) invalid('Schedule a ride within the next 30 days.');
    const times = stopTimes(departure.getTime(), path.edges.map(edge => edge.seconds), 75);
    const arrival = new Date(times.at(-1)!);
    if ((await db.query(overlap, [actorId, departure, arrival])).rows.length) conflict('This journey overlaps another ride.');
    const allowed = new Set((await db.query<{ community_id: string }>("SELECT community_id FROM memberships WHERE actor_id=$1 AND status='approved'", [actorId])).rows.map(row => row.community_id));
    const scopes = [...new Set(value.communities)];
    if (scopes.some(id => !allowed.has(id))) denied();
    const id = randomUUID();
    await db.query(`INSERT INTO rides(id,driver_id,origin,destination,departure,arrival,seats,path,times,public,series_id,occurrence_day)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, actorId, value.origin, value.destination, departure, arrival, value.seats, JSON.stringify(path.stops), JSON.stringify(times),
      value.public, series?.id || null, series?.day || null]);
    for (const scope of scopes) await db.query('INSERT INTO ride_scopes VALUES ($1,$2)', [id, scope]);
    await event(db, 'RidePublished', { rideId: id });
    return id;
  }

  async preview(payload: unknown) {
    const { origin, destination } = z.object({ origin: z.string(), destination: z.string() }).strict().parse(payload);
    const path = shortestPath(fixtureEdges, origin, destination);
    if (!path || path.stops.length < 2) invalid('Choose two connected fixture stops.');
    return path;
  }

  async ride(actorId: string, id: string, db: DatabaseQuery = this.db): Promise<Trip> {
    return (await db.query<Trip>(`${rideSelect} WHERE r.id=$2 AND ${visible}`, [actorId, id])).rows[0] ?? missing();
  }

  private async candidates(db: DatabaseQuery, ride: Trip, origin: string, destination: string, seats: number, earliest: Date) {
    const occupied = (await db.query<Segment & Row>(
      "SELECT pickup,dropoff,seats FROM bookings WHERE ride_id=$1 AND status='confirmed'", [ride.id])).rows;
    return this.matchCandidates(ride,origin,destination,seats,earliest,occupied);
  }

  private matchCandidates(ride: Trip, origin: string, destination: string, seats: number, earliest: Date, occupied: Segment[]) {
    const matches: Candidate[] = [];
    for (const { pickup, dropoff } of projectOrdered(ride.path, origin, destination)) {
      if (ride.times[pickup] < earliest.getTime()) continue;
      const available = availableSeats(ride.seats, occupied, pickup, dropoff);
      if (available >= seats) matches.push({ pickup, dropoff, available, pickupAt: new Date(ride.times[pickup]).toISOString(),
        dropoffAt: new Date(ride.times[dropoff]).toISOString() });
    }
    return matches;
  }

  async search(actorId: string, payload: unknown) {
    const value = searchInput.parse(payload);
    if (!places.some(place => place.id === value.origin) || !places.some(place => place.id === value.destination)) invalid('Select both fixture stops.');
    const general = value.scope === 'general';
    if (!general && !(await this.db.query("SELECT 1 FROM memberships WHERE actor_id=$1 AND community_id=$2 AND status='approved'", [actorId, value.scope])).rows.length) denied();
    const start = new Date(value.earliest);
    const rides = (await this.db.query<Trip & {occupied:Segment[]}>(`WITH candidates AS (
      ${rideSelect} WHERE r.driver_id<>$1 AND r.status='published' AND r.departure>clock_timestamp()
        AND r.arrival >= $2 AND r.departure < $2::timestamptz + interval '24 hours'
        AND ${general ? 'r.public' : 'EXISTS(SELECT 1 FROM ride_scopes s WHERE s.ride_id=r.id AND s.community_id=$3)'}
        ORDER BY r.departure,r.id LIMIT 41
      ) SELECT c.*,COALESCE((SELECT jsonb_agg(jsonb_build_object('pickup',b.pickup,'dropoff',b.dropoff,'seats',b.seats))
        FROM bookings b WHERE b.ride_id=c.id AND b.status='confirmed'),'[]'::jsonb) AS occupied
      FROM candidates c ORDER BY c.departure,c.id`, general ? [actorId, start] : [actorId, start, value.scope])).rows;
    const matches: { id: string; driver: string; pickup: string; dropoff: string; pickupAt: string; dropoffAt: string; available: number; path: string[] }[] = [];
    const partial = rides.length > 40;
    for (const ride of rides.slice(0, 40)) {
      const [candidate] = this.matchCandidates(ride,value.origin,value.destination,value.seats,start,ride.occupied);
      if (candidate) matches.push({ id: ride.id, driver: ride.driver, pickup: value.origin, dropoff: value.destination, pickupAt: candidate.pickupAt, dropoffAt: candidate.dropoffAt, available: candidate.available,
        path: ride.path.slice(candidate.pickup, candidate.dropoff + 1) });
    }
    return { matches: matches
      .sort((a, b) => a.pickupAt.localeCompare(b.pickupAt) || a.id.localeCompare(b.id)), partial };
  }

  async mine(actorId: string) {
    const rides = (await this.db.query<Trip>(`${rideSelect} WHERE driver_id=$1 ORDER BY departure DESC LIMIT 50`, [actorId])).rows.map(safeTrip);
    const offers = (await this.db.query(`SELECT o.id,o.ride_id,o.actor_id,o.origin,o.destination,o.driver_ok,o.passenger_ok,o.booking_id,
      o.expires,CASE WHEN o.status='proposed' AND o.expires<=clock_timestamp() THEN 'expired' ELSE o.status END AS status,
      o.pickup_at,o.dropoff_at,d.name AS driver,p.name AS passenger FROM offers o
      JOIN rides r ON r.id=o.ride_id JOIN people d ON d.id=r.driver_id JOIN people p ON p.id=o.actor_id
      WHERE r.driver_id=$1 OR o.actor_id=$1 ORDER BY o.pickup_at DESC LIMIT 50`, [actorId])).rows;
    const bookings = (await this.db.query(`SELECT b.id,b.status,b.pickup_at,b.dropoff_at,o.origin,o.destination,d.name AS driver,p.name AS passenger
      FROM bookings b JOIN offers o ON o.id=b.offer_id JOIN rides r ON r.id=b.ride_id
      JOIN people d ON d.id=r.driver_id JOIN people p ON p.id=b.actor_id
      WHERE r.driver_id=$1 OR b.actor_id=$1 ORDER BY b.pickup_at DESC LIMIT 50`, [actorId])).rows;
    return { rides, offers, bookings };
  }

  async booking(actorId: string, id: string) {
    const booking = (await this.db.query(`SELECT b.id,b.status,b.pickup_at,b.dropoff_at,b.seats,
      o.origin,o.destination,d.name AS driver,p.name AS passenger
      FROM bookings b JOIN offers o ON o.id=b.offer_id JOIN rides r ON r.id=b.ride_id
      JOIN people d ON d.id=r.driver_id JOIN people p ON p.id=b.actor_id
      WHERE b.id=$2 AND (r.driver_id=$1 OR b.actor_id=$1)`, [actorId, id])).rows[0];
    return booking ?? missing();
  }

  private async request(db: DatabaseQuery, actor: string, value: { id: string; origin: string; destination: string; seats: number; pickupAt: string }) {
    const ride = await this.ride(actor, value.id, db);
    const time = await now(db);
    if (ride.driver_id === actor) denied();
    if (ride.status !== 'published' || ride.departure <= time) conflict('This ride is no longer accepting requests.');
    const candidate = (await this.candidates(db, ride, value.origin, value.destination, value.seats, time))
      .find(option => option.pickupAt === value.pickupAt);
    if (!candidate) conflict('This pickup is no longer available. Search again for current options.');
    await db.query("UPDATE offers SET status='cancelled' WHERE ride_id=$1 AND actor_id=$2 AND status='proposed' AND expires<=$3", [ride.id, actor, time]);
    if ((await db.query("SELECT 1 FROM offers WHERE ride_id=$1 AND actor_id=$2 AND status IN ('proposed','confirmed')", [ride.id, actor])).rows.length)
      conflict('You already have a request for this ride.');
    const id = randomUUID();
    await db.query(`INSERT INTO offers(id,ride_id,actor_id,origin,destination,pickup,dropoff,seats,pickup_at,dropoff_at,expires)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, ride.id, actor, value.origin, value.destination, candidate.pickup, candidate.dropoff,
        value.seats, candidate.pickupAt, candidate.dropoffAt, new Date(Math.min(ride.departure.getTime(), time.getTime() + 600000))]);
    await event(db, 'PassengerRequestOpened', { offerId: id, rideId: ride.id });
    return { id, status: 'proposed' };
  }

  private async resolve(db: DatabaseQuery, actor: string, id: string, accept: boolean) {
    const offer = (await db.query<Offer>('SELECT o.*,r.driver_id FROM offers o JOIN rides r ON r.id=o.ride_id WHERE o.id=$1', [id])).rows[0];
    if (!offer || (offer.actor_id !== actor && offer.driver_id !== actor)) missing();
    if (accept && offer.driver_id !== actor) denied();
    if (offer.status !== 'proposed' || offer.expires <= await now(db)) conflict('This request is no longer open.');
    if (!accept) {
      await db.query("UPDATE offers SET status='declined' WHERE id=$1", [id]);
      return { id, status: 'declined' };
    }
    const ride = await this.ride(offer.actor_id, offer.ride_id, db);
    if (ride.status !== 'published' || ride.departure <= await now(db)) conflict('This journey is no longer available.');
    if ((await db.query(overlap, [offer.actor_id, offer.pickup_at, offer.dropoff_at])).rows.length) conflict('The passenger has an overlapping ride.');
    const candidate = (await this.candidates(db, ride, String(offer.origin), String(offer.destination), offer.seats, offer.pickup_at))
      .find(option => option.pickup === offer.pickup && option.dropoff === offer.dropoff && option.pickupAt === offer.pickup_at.toISOString());
    if (!candidate) conflict('The requested seats are no longer available for this segment.');
    const booking = randomUUID();
    await db.query(`INSERT INTO bookings(id,offer_id,ride_id,actor_id,pickup,dropoff,seats,pickup_at,dropoff_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [booking, id, ride.id, offer.actor_id, offer.pickup, offer.dropoff, offer.seats, offer.pickup_at, offer.dropoff_at]);
    await db.query("UPDATE offers SET driver_ok=true,status='confirmed',booking_id=$2 WHERE id=$1", [id, booking]);
    await event(db, 'BookingConfirmed', { bookingId: booking, rideId: ride.id });
    return { id: booking, status: 'confirmed' };
  }

  private async cancel(db: DatabaseQuery, actor: string, id: string, ride: boolean) {
    let actors: string[] = [];
    if (ride) {
      const item = await this.ride(actor, id, db);
      if (item.driver_id !== actor) missing();
      if (item.departure <= await now(db)) conflict('This ride is past its departure time.');
      await db.query("UPDATE rides SET status='cancelled' WHERE id=$1", [id]);
      if (item.series_id) await db.query(`INSERT INTO ride_series_exceptions(series_id,occurrence_day)
        SELECT series_id,occurrence_day FROM rides WHERE id=$1 ON CONFLICT DO NOTHING`, [id]);
      await db.query("UPDATE bookings SET status='cancelled' WHERE ride_id=$1 AND status='confirmed'", [id]);
      const cancelled = await db.query<{ actor_id: string }>(
        "UPDATE offers SET status='cancelled' WHERE ride_id=$1 AND status IN ('proposed','confirmed') RETURNING actor_id", [id]);
      actors = cancelled.rows.map(row => row.actor_id);
    } else {
      const item = (await db.query(`UPDATE bookings b SET status='cancelled' FROM rides r
        WHERE b.id=$1 AND r.id=b.ride_id AND (b.actor_id=$2 OR r.driver_id=$2) AND r.departure>clock_timestamp()
        RETURNING b.offer_id`, [id, actor])).rows[0];
      if (!item) missing();
      await db.query("UPDATE offers SET status='cancelled' WHERE id=$1", [item.offer_id]);
    }
    await event(db, ride ? 'RideCancelled' : 'BookingCancelled', { id, ...(ride ? { actors } : {}) });
    return { id, status: 'cancelled' };
  }

  async viewRide(actor: string, id: string) { return safeTrip(await this.ride(actor, id)); }
}
