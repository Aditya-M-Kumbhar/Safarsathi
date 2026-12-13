const india = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayMs = 86400000;

export function scheduledDates(first: Date, until: string, weekdays: readonly number[]) {
  const firstLocalDay = india.format(first);
  const firstDay = Date.parse(firstLocalDay + 'T00:00:00Z');
  const span = (Date.parse(until + 'T00:00:00Z') - firstDay) / dayMs;
  if (!Number.isInteger(span) || span < 0 || span > 29 || !weekdays.includes(new Date(firstDay).getUTCDay())) return null;
  const dates = [];
  // Asia/Kolkata has a fixed offset across the supported scheduling horizon.
  for (let day = 0; day <= span; day++) {
    const occurrence = new Date(first.getTime() + day * dayMs);
    const key = india.format(occurrence);
    const weekday = new Date(firstDay + day * dayMs).getUTCDay();
    if (weekdays.includes(weekday)) dates.push({ day: key, departure: occurrence.toISOString() });
  }
  return dates;
}
