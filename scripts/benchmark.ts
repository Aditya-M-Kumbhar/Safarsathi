import { performance } from 'node:perf_hooks';
import { projectOrdered, availableSeats } from '../packages/matching/index.ts';
import { fixtureEdges } from '../packages/test-fixtures/index.ts';
import { shortestPath } from '../packages/geo/index.ts';

function report(durations: number[], metadata: Record<string, number | string>) {
  durations.sort((a, b) => a - b);
  const percentile = (fraction: number) => Number(durations[Math.ceil(fraction*durations.length)-1].toFixed(3));
  console.log(JSON.stringify({ ...metadata,unit:'ms',p50:percentile(.50),p95:percentile(.95),p99:percentile(.99) }));
}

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
  report(durations,{ journeys:size,scope:'pure ordered projection and capacity sweep' });
}

const reservations = Array.from({ length:99 }, (_,index) => {
  const pickup = (index * 79661) % 24000000;
  return { pickup,dropoff:pickup+1000000+(index%4)*500000,seats:1 };
});
const durations: number[] = [];
let available = 0;
for (let trial = 0; trial < 100; trial++) {
  const start = performance.now();
  for (let request = 0; request < 1000; request++) {
    const pickup = (request * 100321) % 28000000;
    available += availableSeats(6,reservations,pickup,pickup+2000000);
  }
  durations.push(performance.now()-start);
}
report(durations,{ scope:'pure managed segment capacity',reservations:reservations.length,
  checksPerTrial:1000,routeKm:30,checksum:available });
