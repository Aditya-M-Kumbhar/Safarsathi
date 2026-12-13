import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { driver, passenger, community } from '../../packages/test-fixtures/index.ts';
import { migrate, openDatabase, type Database } from './db.ts';
import { Market } from './market.ts';
import { SafetyOperations } from './safety.ts';
import { dispatchNotifications, markNotificationRead, notifications } from '../worker/notifications.ts';

let db: Database;
let market: Market;
before(async () => {
  db = await openDatabase();
  await migrate(db);
  market = new Market(db, 'test-invite-key');
  await market.seed();
});
after(async () => { await db?.close(); });

test('notifications survive worker retries and remain private to the recipient', async () => {
  const host = await market.actor(driver);
  const rider = await market.actor(passenger);
  await market.command(rider, randomUUID(), 'community/join', { id: community });
  await market.command(host, randomUUID(), 'community/approve', { id: community, member: passenger });
  const broken = randomUUID();
  await db.query('INSERT INTO outbox(id,type,payload) VALUES ($1,$2,$3)', [broken, 'InvalidContract', '{}']);
  await Promise.all([dispatchNotifications(db), dispatchNotifications(db)]);
  const updates = await notifications(db, passenger);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].kind, 'CommunityMembershipApproved');
  assert.equal((await notifications(db, driver)).length, 0);
  assert.equal(await markNotificationRead(db, driver, String(updates[0].event_id)), false);
  assert.equal(await markNotificationRead(db, passenger, String(updates[0].event_id)), true);
  assert.ok((await notifications(db, passenger))[0].read_at);
  for (let i = 0; i < 4; i++) {
    await db.query('UPDATE outbox SET available_at=clock_timestamp() WHERE id=$1', [broken]);
    await dispatchNotifications(db);
  }
  const failed = (await db.query('SELECT attempts,failed_at,processed_at FROM outbox WHERE id=$1', [broken])).rows[0];
  assert.equal(failed.attempts, 5);
  assert.ok(failed.failed_at);
  assert.equal(failed.processed_at, null);
  assert.equal((await notifications(db, passenger)).length, 1);
});

test('staff reporting intake and queue require distinct capabilities and MFA', async () => {
  const safety = new SafetyOperations(db);
  const rider = await market.actor(passenger);
  const staff = await market.actor(driver);
  const elevated = { ...staff, assurance: 'aal2' as const };
  await db.query('INSERT INTO managed_accounts(id) VALUES ($1)', [staff.id]);
  await db.query("INSERT INTO platform_roles VALUES ($1,'operations_admin'),($1,'safety_reviewer')", [staff.id]);
  const payload = { category: 'unsafe-driving', summary: 'Synthetic incident for testing.' };
  const key = randomUUID();
  await assert.rejects(safety.submit(rider, key, payload), { status: 503 });
  await assert.rejects(safety.setAvailability(staff, { open: true, reason: 'Coverage trial' }), { status: 403 });
  await safety.setAvailability(elevated, { open: true, reason: 'Verified staffing for synthetic test' });
  const created = await safety.submit(rider, key, payload);
  assert.deepEqual(await safety.submit(rider, key, payload), created);
  await assert.rejects(safety.submit(rider, key, { ...payload, category: 'other' }), { status: 409 });
  assert.equal((await safety.mine(rider))[0].id, created.id);
  assert.equal((await safety.mine(staff)).length, 0);
  await assert.rejects(safety.queue(rider), { status: 403 });
  await assert.rejects(safety.queue(staff), { status: 403 });
  assert.equal((await safety.queue(elevated))[0].id, created.id);
  await safety.close(elevated, created.id, { reason: 'Synthetic report reviewed' });
  assert.equal((await safety.queue(elevated)).length, 0);
  assert.ok((await safety.mine(rider))[0].closed_at);
  assert.equal((await db.query('SELECT * FROM operational_audit')).rows.length, 2);
});
