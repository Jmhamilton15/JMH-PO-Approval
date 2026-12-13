/** Whole business days (Mon-Fri) between two instants. Holidays are not counted out. */
export function businessDaysBetween(from: Date, to: Date): number {
  if (to <= from) return 0;
  let days = 0;
  const d = new Date(from);
  for (;;) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d > to) break;
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) days++;
  }
  return days;
}
