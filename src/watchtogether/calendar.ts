// Calendar months, quarters and years in a time zone, for Wrapped. A period is
// named by a key: "2026-11" (a month), "2026-Q4" (a quarter) or "2026" (a
// year), and covers [start, end) in ms, from local midnight on its first day.

export type PeriodKind = "month" | "quarter" | "year";

export interface CalendarPeriod {
  kind: PeriodKind;
  key: string;
  /** "November 2026", "Q4 2026", "2026". */
  label: string;
  start: number;
  end: number;
}

/** A moment's wall-clock fields in a zone. Month is 0-based, like Date's. */
export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(zone, f);
  }
  return f;
}

export function zonedParts(ms: number, zone: string): ZonedParts {
  const parts: Record<string, number> = {};
  for (const p of formatter(zone).formatToParts(ms)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return {
    year: parts["year"]!,
    month: parts["month"]! - 1,
    day: parts["day"]!,
    hour: parts["hour"]!,
    minute: parts["minute"]!,
    second: parts["second"]!,
  };
}

/** How far the zone's wall clock is ahead of UTC at a moment, in ms. */
function offsetAt(ms: number, zone: string): number {
  const p = zonedParts(ms, zone);
  const wall = Date.UTC(p.year, p.month, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(ms / 1000) * 1000;
}

/** The moment a wall-clock time happens in a zone. Overflowing fields roll over (month 12 is next January). */
export function zonedTime(zone: string, year: number, month: number, day = 1, hour = 0): number {
  const wall = Date.UTC(year, month, day, hour);
  // The offset at the guess may differ from the one at the answer across a DST change: settle it twice.
  let utc = wall - offsetAt(wall, zone);
  utc = wall - offsetAt(utc, zone);
  return utc;
}

/** "2026-11-14", a moment's local day in a zone. */
export function dayKey(ms: number, zone: string): string {
  const p = zonedParts(ms, zone);
  return `${p.year}-${String(p.month + 1).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** month is 0–11 for a month, 0–3 for a quarter, ignored for a year. */
export function calendarPeriod(kind: PeriodKind, year: number, index: number, zone: string): CalendarPeriod {
  switch (kind) {
    case "month":
      return {
        kind,
        key: `${year}-${String(index + 1).padStart(2, "0")}`,
        label: `${MONTHS[index]} ${year}`,
        start: zonedTime(zone, year, index),
        end: zonedTime(zone, year, index + 1),
      };
    case "quarter":
      return {
        kind,
        key: `${year}-Q${index + 1}`,
        label: `Q${index + 1} ${year}`,
        start: zonedTime(zone, year, index * 3),
        end: zonedTime(zone, year, index * 3 + 3),
      };
    case "year":
      return { kind, key: String(year), label: String(year), start: zonedTime(zone, year, 0), end: zonedTime(zone, year + 1, 0) };
  }
}

/** The period a key names, or null for anything else. */
export function periodFromKey(key: string, zone: string): CalendarPeriod | null {
  const k = key.trim().toUpperCase();
  let m = /^(\d{4})$/.exec(k);
  if (m) return calendarPeriod("year", Number(m[1]), 0, zone);
  m = /^(\d{4})-Q([1-4])$/.exec(k);
  if (m) return calendarPeriod("quarter", Number(m[1]), Number(m[2]) - 1, zone);
  m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(k);
  if (m) return calendarPeriod("month", Number(m[1]), Number(m[2]) - 1, zone);
  return null;
}

/** The month, quarter or year a moment falls in. */
export function periodContaining(kind: PeriodKind, ms: number, zone: string): CalendarPeriod {
  const { year, month } = zonedParts(ms, zone);
  return calendarPeriod(kind, year, kind === "month" ? month : kind === "quarter" ? Math.floor(month / 3) : 0, zone);
}

/** The months from the one holding `fromMs` to the one holding `toMs`, oldest first. */
export function monthsBetween(fromMs: number, toMs: number, zone: string): CalendarPeriod[] {
  const from = zonedParts(fromMs, zone);
  const to = zonedParts(toMs, zone);
  const months: CalendarPeriod[] = [];
  for (let i = from.year * 12 + from.month; i <= to.year * 12 + to.month; i++) {
    months.push(calendarPeriod("month", Math.floor(i / 12), i % 12, zone));
  }
  return months;
}

const SPAN: Record<PeriodKind, number> = { month: 0, quarter: 1, year: 2 };

/**
 * The periods worth offering, given the months that have plays: those months,
 * and the quarters and years around them. Newest first, a month before the
 * quarter and year it ends (November 2026, Q4 2026, 2026, October 2026, …).
 */
export function periodsFromMonths(months: CalendarPeriod[], nowMs: number, zone: string): CalendarPeriod[] {
  const byKey = new Map<string, CalendarPeriod>();
  for (const month of months) {
    byKey.set(month.key, month);
    const q = periodContaining("quarter", month.start, zone);
    const y = periodContaining("year", month.start, zone);
    byKey.set(q.key, q);
    byKey.set(y.key, y);
  }
  const latest = (p: CalendarPeriod) => Math.min(p.end, nowMs);
  return [...byKey.values()].sort((a, b) => latest(b) - latest(a) || SPAN[a.kind] - SPAN[b.kind]);
}
