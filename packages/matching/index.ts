export interface Segment { pickup: number; dropoff: number; seats: number }

export function projectOrdered(stops: readonly string[], origin: string, destination: string) {
  return stops.flatMap((stop, pickup) => stop === origin
    ? stops.flatMap((end, dropoff) => end === destination && dropoff > pickup ? [{ pickup, dropoff }] : [])
    : []);
}

export function availableSeats(capacity: number, existing: readonly Segment[], pickup: number, dropoff: number) {
  if (pickup < 0 || dropoff <= pickup) return 0;
  let available = capacity;
  for (let i = pickup; i < dropoff; i++) {
    const used = existing.reduce((sum, booking) => sum + (booking.pickup <= i && i < booking.dropoff ? booking.seats : 0), 0);
    available = Math.min(available, capacity - used);
  }
  return Math.max(0, available);
}

export function checkCapacity(capacity: number, existing: readonly Segment[], candidate: Segment) {
  return candidate.seats > 0 && availableSeats(capacity, existing, candidate.pickup, candidate.dropoff) >= candidate.seats;
}

export function stopTimes(departure: number, legs: readonly number[], dwell: number) {
  const times = [departure];
  for (const leg of legs) times.push(times.at(-1)! + (leg + dwell) * 1000);
  return times;
}
