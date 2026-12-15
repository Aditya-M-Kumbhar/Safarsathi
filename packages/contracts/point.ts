export function isWorldPoint(value: unknown): value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [lon, lat] = value;
  return typeof lon === 'number' && typeof lat === 'number' &&
    lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}
