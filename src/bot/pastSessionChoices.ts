// How a past listening session is named in a list of choices (/relive's
// autocomplete, the site's command box): when, how long, and how it opened.
import type { PastSession } from "../watchtogether/pastSessions.js";

const AUTOCOMPLETE_LIMIT = 25;
/** Discord's limit on an autocomplete choice's name. */
const CHOICE_MAX = 100;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** "5 h ago", "yesterday", "3 days ago", "2 weeks ago", "4 months ago", "a year ago". */
export function ago(ms: number, nowMs = Date.now()): string {
  const diff = Math.max(0, nowMs - ms);
  const n = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (diff < DAY_MS) return `${Math.max(1, Math.floor(diff / HOUR_MS))} h ago`;
  const days = Math.floor(diff / DAY_MS);
  if (days === 1) return "yesterday";
  if (days < 14) return n(days, "day");
  if (days < 60) return n(Math.floor(days / 7), "week");
  if (days < 365) return n(Math.floor(days / 30), "month");
  const years = Math.floor(days / 365);
  return years === 1 ? "a year ago" : n(years, "year");
}

/** "45 min", "2 h 50", "3 h". */
export function span(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const rest = min % 60;
  return rest === 0 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ${String(rest).padStart(2, "0")}`;
}

/** "3 days ago · 34 tracks · 2 h 50 · opened with Title", cut to Discord's limit. */
export function choiceName(session: PastSession, nowMs = Date.now()): string {
  const name = `${ago(session.startMs, nowMs)} · ${session.tracks} tracks · ${span(session.endMs - session.startMs)} · opened with ${session.opener}`;
  return name.length <= CHOICE_MAX ? name : `${name.slice(0, CHOICE_MAX - 1)}…`;
}

/** Choices for what's typed: newest first, those whose opener matches. */
export function sessionChoices(
  sessions: PastSession[],
  typed: string,
  nowMs = Date.now(),
  limit = AUTOCOMPLETE_LIMIT,
): { name: string; value: string }[] {
  const t = typed.trim().toLowerCase();
  return sessions
    .filter((s) => !t || choiceName(s, nowMs).toLowerCase().includes(t))
    .slice(0, limit)
    .map((s) => ({ name: choiceName(s, nowMs), value: String(s.id) }));
}
