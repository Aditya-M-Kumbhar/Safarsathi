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
