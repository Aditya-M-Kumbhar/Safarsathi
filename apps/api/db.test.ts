import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { test } from 'node:test';
import { openDatabase } from './db.ts';

test('a stalled PostgreSQL connection releases the waiting request', { timeout: 12000 }, async () => {
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const db = await openDatabase(`postgres://fixture@127.0.0.1:${address.port}/fixture?sslmode=disable`);
  try {
    await assert.rejects(db.query('SELECT 1'), /timeout/i);
  } finally {
    for (const socket of sockets) socket.destroy();
    await db.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
