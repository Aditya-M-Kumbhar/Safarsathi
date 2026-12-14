export function isPunePoint(value: unknown): value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [lon, lat] = value;
  return typeof lon === 'number' && typeof lat === 'number' &&
    lon >= 73.63 && lon <= 74.08 && lat >= 18.35 && lat <= 18.77;
}
