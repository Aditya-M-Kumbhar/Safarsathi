import { performance } from 'node:perf_hooks';
import { projectOrdered, availableSeats } from '../packages/matching/index.ts';
import { fixtureEdges } from '../packages/test-fixtures/index.ts';
import { shortestPath } from '../packages/geo/index.ts';

const route = shortestPath(fixtureEdges, 'hinjawadi', 'station')!;
for (const size of [100, 1000, 10000]) {
  const durations = [];
  for (let trial = 0; trial < 100; trial++) {
    const start = performance.now();
    for (let index = 0; index < size; index++) {
      for (const match of projectOrdered(route.stops, 'wakad', 'coep'))
        availableSeats(3, [{ pickup: index % 4, dropoff: 5, seats: 1 }], match.pickup, match.dropoff);
    }
    durations.push(performance.now() - start);
  }
  durations.sort((a, b) => a - b);
  console.log(JSON.stringify({ journeys: size, unit: 'ms', scope: 'pure ordered projection and capacity sweep',
    p50: durations[49], p95: durations[94], p99: durations[98] }));
}
