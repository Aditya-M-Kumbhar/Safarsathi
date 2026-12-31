import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, migrate, type Database } from './db.ts';
import { Market, DomainError } from './market.ts';
import { driver, passenger, community } from '../../packages/test-fixtures/index.ts';

let db: Database;
let market: Market;
const external = process.env.DATABASE_URL;
const third = '10000000-0000-4000-8000-000000000003';
before(async () => {
  db = await openDatabase(external);
  await migrate(db);
  market = new Market(db, 'synthetic-integration-key');
  await market.seed();
});
after(async () => { await db?.close(); });
const future = (hours: number) => new Date(Date.now() + hours * 3600000).toISOString();
const publish = { origin: 'wakad', destination: 'station', departure: future(12), seats: 1, public: false, communities: [community] };
const isStatus = (status: number) => (error: unknown) => error instanceof DomainError && error.status === status;

test('private ride visibility, direct ID access, approved scope and General default', async () => {
  const owner = await market.actor(driver);
  const rider = await market.actor(passenger);
  const published = await market.command(owner, randomUUID(), 'ride/publish', publish);
  await assert.rejects(market.viewRide(rider.id, published.id), isStatus(404));
  await assert.rejects(market.command(rider, randomUUID(), 'ride/publish', { ...publish, public: true }), isStatus(403));
  const query = { origin: 'wakad', destination: 'coep', earliest: future(11), seats: 1, scope: 'general' };
  assert.equal((await market.search(rider.id, query)).matches.some(ride => ride.id === published.id), false);
  await market.command(rider, randomUUID(), 'community/join', { id: community });
  await assert.rejects(market.search(rider.id, { ...query, scope: community }), isStatus(403));
  await market.command(owner, randomUUID(), 'community/approve', { id: community, member: rider.id });
  assert.equal((await market.search(rider.id, { ...query, scope: community })).matches[0].id, published.id);
  assert.equal((await market.viewRide(rider.id, published.id)).id, published.id);
});

test('a final invite use is atomic and stores only its digest', async () => {
  const owner = await market.actor(driver);
  const newGroup = await market.command(owner, randomUUID(), 'community/create', {
    name: 'Concurrency fixture group', category: 'Campus', description: 'Invitation concurrency fixture.'
  });
  const key = randomUUID();
  const invitation = await market.command(owner, key, 'community/invite', { id: newGroup.id, uses: 1 }) as { id: string; code: string };
  assert.deepEqual(await market.command(owner, key, 'community/invite', { id: newGroup.id, uses: 1 }), invitation);
  const command = (await db.query('SELECT result FROM commands WHERE key=$1', [key])).rows[0];
  assert.equal(JSON.stringify(command.result).includes(invitation.code), false);
  const results = await Promise.allSettled([market.command(await market.actor(passenger), randomUUID(), 'invite/redeem', { code: invitation.code }),
    market.command(await market.actor(third), randomUUID(), 'invite/redeem', { code: invitation.code })]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  const next = await market.command(owner, randomUUID(), 'community/invite', { id: newGroup.id, uses: 2 }) as { id: string; code: string };
  await market.command(owner, randomUUID(), 'invite/revoke', { id: next.id });
  await assert.rejects(market.previewInvite({ code: next.code }), isStatus(404));
});

test('100 concurrent last-seat decisions commit one booking with stable retries', async () => {
  const owner = await market.actor(driver);
  const ride = await market.command(owner, randomUUID(), 'ride/publish', { ...publish, public: true, departure: future(17), communities: [] });
  const riders = Array.from({ length: 100 }, (_, number) => ({ id: randomUUID(), name: 'Fixture rider ' + number, verified: false }));
  await db.query('INSERT INTO people SELECT v.id,v.name,false FROM jsonb_to_recordset($1::jsonb) AS v(id uuid,name text)', [JSON.stringify(riders)]);
  const query = { origin: 'wakad', destination: 'coep', earliest: future(16), scope: 'general', seats: 1 };
  const match = (await market.search(riders[0].id, query)).matches.find(value => value.id === ride.id)!;
  const offers = [];
  for (const rider of riders) offers.push(await market.command(rider, randomUUID(), 'ride/request',
    { id: ride.id, origin: match.pickup, destination: match.dropoff, seats: 1, pickupAt: match.pickupAt }));
  const attempts = offers.map(offer => ({ id: offer.id, key: randomUUID() }));
  const outcomes = await Promise.allSettled(attempts.map(attempt => market.command(owner, attempt.key, 'offer/accept', { id: attempt.id })));
  const successIndex = outcomes.findIndex(result => result.status === 'fulfilled');
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.ok(outcomes.filter(result => result.status === 'rejected').every(result => isStatus(409)(result.reason)));
  const success = outcomes[successIndex];
  assert.ok(success.status === 'fulfilled');
  const attempt = attempts[successIndex];
  assert.deepEqual(await market.command(owner, attempt.key, 'offer/accept', { id: attempt.id }), success.value);
  await assert.rejects(market.command(owner, attempt.key, 'offer/accept', { id: randomUUID() }), isStatus(409));
  await assert.rejects(market.command(owner, randomUUID(), 'ride/publish', { ...publish, public: true, departure: future(17) }), isStatus(409));
  assert.equal((await market.search(riders[0].id, query)).matches.some(value => value.id === ride.id), false);
  await market.command(owner, randomUUID(), 'booking/cancel', { id: success.value.id });
  assert.equal((await market.search(riders[0].id, query)).matches.find(value => value.id === ride.id)?.available, 1);
});

test('two drivers cannot confirm overlapping journeys for the same passenger', async () => {
  const firstDriver = await market.actor(driver);
  const secondDriver = await market.actor(third);
  const rider = await market.actor(passenger);
  const departure = future(22);
  const first = await market.command(firstDriver, randomUUID(), 'ride/publish', { ...publish, public: true, departure });
  const second = await market.command(secondDriver, randomUUID(), 'ride/publish', { ...publish, public: true, communities: [], departure });
  const query = { origin: 'wakad', destination: 'coep', earliest: future(21), scope: 'general', seats: 1 };
  const matches = (await market.search(rider.id, query)).matches;
  const asks = [];
  for (const ride of [first, second]) {
    const match = matches.find(option => option.id === ride.id)!;
    asks.push(await market.command(rider, randomUUID(), 'ride/request',
      { id: ride.id, origin: match.pickup, destination: match.dropoff, seats: 1, pickupAt: match.pickupAt }));
  }
  const outcomes = await Promise.allSettled([
    market.command(firstDriver, randomUUID(), 'offer/accept', { id: asks[0].id }),
    market.command(secondDriver, randomUUID(), 'offer/accept', { id: asks[1].id })
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.ok(outcomes.some(outcome => outcome.status === 'rejected' && isStatus(409)(outcome.reason)));
});

test('recurrence creates one ride per local weekday and keeps an individual cancellation', async () => {
  const actor = await market.actor(driver);
  const departure = future(72);
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
  const firstDay = date.format(new Date(departure));
  const weekday = new Date(firstDay + 'T00:00:00Z').getUTCDay();
  const key = randomUUID();
  const schedule = { ...publish, departure, public: true, repeat: { days: [weekday], until: date.format(new Date(future(72 + 14 * 24))) } };
  const result = await market.command(actor, key, 'ride/publish', schedule) as { id: string; seriesId: string; count: number };
  assert.equal(result.count, 3);
  assert.deepEqual(await market.command(actor, key, 'ride/publish', schedule), result);
  await market.command(actor, randomUUID(), 'ride/cancel', { id: result.id });
  const occurrences = (await db.query('SELECT id,status FROM rides WHERE series_id=$1 ORDER BY occurrence_day', [result.seriesId])).rows;
  assert.deepEqual(occurrences.map(ride => ride.status), ['cancelled','published','published']);
  assert.equal((await db.query('SELECT 1 FROM ride_series_exceptions WHERE series_id=$1', [result.seriesId])).rows.length, 1);
  await assert.rejects(market.command(actor, randomUUID(), 'ride/publish', schedule), isStatus(409));
  assert.equal((await db.query('SELECT 1 FROM ride_series WHERE driver_id=$1', [actor.id])).rows.length, 1);
});

test('community roles prevent escalation and invitations cannot bypass a suspension', async () => {
  const owner = await market.actor(driver);
  const rider = await market.actor(passenger);
  const group = await market.command(owner, randomUUID(), 'community/create',
    { name: 'Fixture role checks', category: 'Campus', description: 'Scope and ownership tests.' });
  const id = group.id;
  const code = await market.command(owner, randomUUID(), 'community/invite', { id, uses: 3 }) as { code: string };
  await market.command(rider, randomUUID(), 'invite/redeem', { code: code.code });
  await market.command(owner, randomUUID(), 'community/role', { id, member: rider.id, role: 'moderator' });
  assert.equal((await market.members(rider.id, id)).length, 2);
  await assert.rejects(market.invitations(rider.id, id), isStatus(403));
  await assert.rejects(market.command(rider, randomUUID(), 'community/role', { id, member: owner.id, role: 'administrator' }), isStatus(403));
  await market.command(owner, randomUUID(), 'community/suspend', { id, member: rider.id });
  await assert.rejects(market.command(rider, randomUUID(), 'invite/redeem', { code: code.code }), isStatus(404));
  await assert.rejects(market.command(rider, randomUUID(), 'community/leave', { id }), isStatus(403));
  await market.command(owner, randomUUID(), 'community/restore', { id, member: rider.id });
  await assert.rejects(market.command({ ...owner, assurance: 'aal1' }, randomUUID(), 'community/transfer-owner', { id, member: rider.id }), isStatus(403));
  await market.command({ ...owner, assurance: 'aal2' }, randomUUID(), 'community/transfer-owner', { id, member: rider.id });
  assert.equal((await market.members(rider.id, id)).find(member => member.id === rider.id)?.role, 'owner');
  await assert.rejects(market.command(rider, randomUUID(), 'community/leave', { id }), isStatus(409));
  await market.command({ ...rider, owner: true, assurance: 'aal1' }, randomUUID(), 'community/transfer-owner', { id, member: owner.id });
  assert.equal((await market.members(owner.id, id)).find(member => member.id === owner.id)?.role, 'owner');
});

test('a road draft stores arbitrary selected locations privately and supports idempotent retries', async () => {
  const owner = await market.actor(driver);
  const other = await market.actor(passenger);
  const input = { origin: { id: 'pin1', label: 'Main gate', point: [73.845,18.523] },
    destination: { id: 'pin2', label: 'North entrance', point: [73.81,18.56] }, seats: 2, departure: future(6) };
  const key = randomUUID();
  const draft = await market.command(owner, key, 'road-draft/create', input);
  assert.deepEqual(await market.command(owner, key, 'road-draft/create', input), draft);
  assert.equal((await market.roadDrafts(owner.id)).length, 1);
  assert.deepEqual(await market.roadDrafts(other.id), []);
  await assert.rejects(market.command(other, randomUUID(), 'road-draft/remove', { id: draft.id }), isStatus(404));
  await market.command(owner, randomUUID(), 'road-draft/remove', { id: draft.id });
  assert.deepEqual(await market.roadDrafts(owner.id), []);
});
