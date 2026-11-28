import { describe, expect, it } from "vitest";
import {
  calendarPeriod,
  dayKey,
  monthsBetween,
  periodContaining,
  periodFromKey,
  periodsFromMonths,
  zonedTime,
} from "../src/watchtogether/calendar.js";

const PARIS = "Europe/Paris";
const NY = "America/New_York";

describe("periods in a time zone", () => {
  it("starts a month at local midnight", () => {
    const nov = calendarPeriod("month", 2026, 10, PARIS);
    expect(new Date(nov.start).toISOString()).toBe("2026-10-31T23:00:00.000Z");
    expect(new Date(nov.end).toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(nov.key).toBe("2026-11");
    expect(nov.label).toBe("November 2026");
  });

  it("follows daylight saving time across a period", () => {
    // Paris is UTC+2 in summer, UTC+1 in winter.
    const q4 = calendarPeriod("quarter", 2026, 3, PARIS);
    expect(new Date(q4.start).toISOString()).toBe("2026-09-30T22:00:00.000Z");
    expect(new Date(q4.end).toISOString()).toBe("2026-12-31T23:00:00.000Z");
    const march = calendarPeriod("month", 2026, 2, NY);
    expect(new Date(march.start).toISOString()).toBe("2026-03-01T05:00:00.000Z");
    expect(new Date(march.end).toISOString()).toBe("2026-04-01T04:00:00.000Z");
  });

  it("rolls a year over", () => {
    const y = calendarPeriod("year", 2026, 0, "UTC");
    expect(y.start).toBe(Date.UTC(2026, 0, 1));
    expect(y.end).toBe(Date.UTC(2027, 0, 1));
    expect(zonedTime("UTC", 2026, 12)).toBe(Date.UTC(2027, 0, 1));
  });

  it("reads keys", () => {
    expect(periodFromKey("2026", PARIS)?.kind).toBe("year");
    expect(periodFromKey("2026-q4", PARIS)?.label).toBe("Q4 2026");
    expect(periodFromKey("2026-03", PARIS)?.label).toBe("March 2026");
    for (const bad of ["", "2026-13", "2026-Q5", "26", "2026-3", "november"]) expect(periodFromKey(bad, PARIS)).toBeNull();
  });

  it("finds the period a moment is in, by local time", () => {
    // 23:30 UTC on Oct 31 is already November in Paris.
    const at = Date.UTC(2026, 9, 31, 23, 30);
    expect(periodContaining("month", at, PARIS).key).toBe("2026-11");
    expect(periodContaining("month", at, "UTC").key).toBe("2026-10");
    expect(periodContaining("quarter", at, PARIS).key).toBe("2026-Q4");
    expect(dayKey(at, PARIS)).toBe("2026-11-01");
  });

  it("lists months between two moments", () => {
    const keys = monthsBetween(Date.UTC(2025, 10, 20), Date.UTC(2026, 1, 3), "UTC").map((m) => m.key);
    expect(keys).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });

  it("offers months before the quarter and year they end, newest first", () => {
    const now = Date.UTC(2026, 10, 28);
    const months = ["2025-12", "2026-09", "2026-10", "2026-11"].map((k) => periodFromKey(k, "UTC")!);
    expect(periodsFromMonths(months, now, "UTC").map((p) => p.key)).toEqual([
      "2026-11",
      "2026-Q4",
      "2026",
      "2026-10",
      "2026-09",
      "2026-Q3",
      "2025-12",
      "2025-Q4",
      "2025",
    ]);
  });
});
