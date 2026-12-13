import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableSeats, checkCapacity, projectOrdered, stopTimes } from './index.ts';
import { shortestPath } from '../geo/index.ts';
import { quote } from '../pricing/index.ts';

test('ordered occurrences distinguish a repeated stop and exclude reverse travel', () => {
  assert.deepEqual(projectOrdered(['A','B','C','B','D'], 'B', 'D'), [{ pickup: 1, dropoff: 4 }, { pickup: 3, dropoff: 4 }]);
  assert.deepEqual(projectOrdered(['A','B','C'], 'C', 'A'), []);
});
test('capacity is evaluated on every overlapping segment and frees seats at drop-off', () => {
  const active = [{ pickup: 0, dropoff: 2, seats: 1 }, { pickup: 1, dropoff: 3, seats: 1 }];
  assert.equal(availableSeats(2, active, 1, 4), 0);
  assert.equal(checkCapacity(2, active, { pickup: 2, dropoff: 4, seats: 1 }), true);
  assert.equal(checkCapacity(2, active, { pickup: 2, dropoff: 2, seats: 1 }), false);
});
test('capacity sweep matches an independently expanded occupancy table', () => {
  for (let a = 1; a <= 5; a++) for (let b = a + 1; b <= 6; b++) for (let c = 0; c < 6; c++) {
    const visits = [{ pickup: 0, dropoff: a, seats: 1 }, { pickup: a - 1, dropoff: b, seats: 2 }];
    const reference = visits.map(segment => Array.from({ length: 6 }, (_, at) =>
      Array.from({ length: segment.dropoff - segment.pickup }, (_, offset) => offset + segment.pickup)
        .includes(at) ? segment.seats : 0));
    assert.equal(availableSeats(3, visits, c, c + 1), 3 - reference[0][c] - reference[1][c]);
  }
});
test('directed route includes edge duration and scheduled stopping time', () => {
  const edges = [{ from: 'A', to: 'B', metres: 1000, seconds: 120 }, { from: 'B', to: 'C', metres: 1000, seconds: 120 }];
  assert.equal(shortestPath(edges, 'C', 'A'), null);
  const path = shortestPath(edges, 'A', 'C')!;
  assert.equal(path.metres, 2000);
  assert.deepEqual(stopTimes(0, path.edges.map(edge => edge.seconds), 75), [0, 195000, 390000]);
});
test('integer paise quote respects policy caps and rejects an insufficient budget', () => {
  const input = { journeyPaise: 10000n, journeyMetres: 20000n, sharedMetres: 8000n,
    individualCap: 2500n, remainingCap: 4000n, budget: 2500n };
  assert.equal(quote(input), 2500n);
  assert.equal(quote({ ...input, budget: 2000n }), null);
  assert.equal(quote({ ...input, remainingCap: 0n }), 0n);
  assert.equal(quote({ ...input, journeyMetres: 0n }), null);
});
