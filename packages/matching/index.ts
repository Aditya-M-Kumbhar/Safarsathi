export interface Segment { pickup: number; dropoff: number; seats: number }

export function projectOrdered(stops: readonly string[], origin: string, destination: string) {
  return stops.flatMap((stop, pickup) => stop === origin
    ? stops.flatMap((end, dropoff) => end === destination && dropoff > pickup ? [{ pickup, dropoff }] : [])
    : []);
}

export function availableSeats(capacity: number, existing: readonly Segment[], pickup: number, dropoff: number) {
  if (pickup < 0 || dropoff <= pickup) return 0;
  const events = new Map<number, number>();
  for (const booking of existing) {
    const start = Math.max(pickup, booking.pickup);
    const end = Math.min(dropoff, booking.dropoff);
    if (end <= start) continue;
    events.set(start, (events.get(start) ?? 0) + booking.seats);
    events.set(end, (events.get(end) ?? 0) - booking.seats);
  }
  let used = 0;
  let peak = 0;
  for (const [, delta] of [...events].sort(([a], [b]) => a - b)) {
    used += delta;
    peak = Math.max(peak, used);
  }
  return Math.max(0, capacity - peak);
}

export function checkCapacity(capacity: number, existing: readonly Segment[], candidate: Segment) {
  return candidate.seats > 0 && availableSeats(capacity, existing, candidate.pickup, candidate.dropoff) >= candidate.seats;
}

export function stopTimes(departure: number, legs: readonly number[], dwell: number) {
  const times = [departure];
  for (const leg of legs) times.push(times.at(-1)! + (leg + dwell) * 1000);
  return times;
}
