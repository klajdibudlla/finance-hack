/** Holiday calendars for the demo window (spec: holidays.yaml). */
export const HOLIDAYS: Record<"USNY" | "GBLO", string[]> = {
  USNY: ["2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-04-02", "2027-05-31"],
  GBLO: ["2026-12-25", "2026-12-28", "2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31"],
};

const parse = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);

export function isBusinessDay(date: string, cal: keyof typeof HOLIDAYS): boolean {
  const dow = parse(date).getUTCDay();
  return dow !== 0 && dow !== 6 && !HOLIDAYS[cal].includes(date);
}

export function addDays(date: string, n: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

export function addYears(date: string, n: number): string {
  const d = parse(date);
  d.setUTCFullYear(d.getUTCFullYear() + n);
  return fmt(d);
}

/** Next business day on or after date (FOLLOWING). */
export function rollFollowing(date: string, cal: keyof typeof HOLIDAYS): string {
  let d = date;
  while (!isBusinessDay(d, cal)) d = addDays(d, 1);
  return d;
}

/** Naive spot: trade date + 2 calendar weekdays, NOT holiday-adjusted (this is the planted Scenario B bug). */
export function naiveSpot(tradeDate: string): string {
  let d = tradeDate;
  let n = 0;
  while (n < 2) {
    d = addDays(d, 1);
    const dow = parse(d).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return d;
}
