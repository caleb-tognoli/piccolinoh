// Past listening sessions on the site: how they and their moments read, replaying
// one (with an undo), and the "one year ago today" banner's day and dismissal.
import { signal } from "@preact/signals";
import { act, request } from "../playlists";
import type { Moment, PastSession } from "../protocol";
import { hideToast, showToast } from "../store";
import { formatSec } from "./format";

/** How long the replay toast offers Undo; the server allows it for two minutes. */
const UNDO_TOAST_MS = 30_000;
const DISMISSED_KEY = "piccolinoh:anniversary-dismissed";

/** "Fri 21 Nov, 21:40", with the year when it isn't this one. */
export function sessionLabel(startMs: number, nowMs = Date.now()): string {
  const at = new Date(startMs);
  const sameYear = at.getFullYear() === new Date(nowMs).getFullYear();
  // Weekday apart, so locales don't put a comma after it only when the year shows.
  const weekday = at.toLocaleDateString([], { weekday: "short" });
  const day = at.toLocaleDateString([], { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  return `${weekday} ${day}, ${clock(startMs)}`;
}

/** "21:40" in the viewer's time. */
export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** "45 min", "2 h 50", "3 h". */
export function spanLabel(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const rest = min % 60;
  return rest === 0 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ${String(rest).padStart(2, "0")}`;
}

/** "Ana", "Ana and Ben", "Ana, Ben and Cleo", "Ana, Ben and 3 others" (of `total` people). */
export function namesLabel(names: string[], total = names.length, shown = 3): string {
  if (names.length === 0) return "";
  if (total <= shown && names.length >= total) {
    const all = names.slice(0, total);
    return all.length === 1 ? all[0]! : `${all.slice(0, -1).join(", ")} and ${all.at(-1)!}`;
  }
  const head = names.slice(0, shown - 1);
  const others = total - head.length;
  return `${head.join(", ")} and ${others} other${others === 1 ? "" : "s"}`;
}

/** "34 tracks · 2 h 50 · Ana, Ben and 3 others". */
export function sessionSummary(s: PastSession): string {
  const people = namesLabel(s.people, s.peopleCount);
  return [`${s.tracks.toLocaleString()} tracks`, spanLabel(s.endMs - s.startMs), people].filter(Boolean).join(" · ");
}

/** How it ended then: "Ben skipped it after 0:42", "cut off after 1:20", or nothing when it played out. */
export function endLabel(moment: Moment): string | undefined {
  const { end } = moment;
  if (end.how === "skipped") return `${end.by ?? "someone"} skipped it after ${formatSec(end.playedSec)}`;
  if (end.how === "interrupted") return `cut off after ${formatSec(end.playedSec)}`;
  return undefined;
}

/** "Fri 21 Nov, 23:14 · Ana, Ben and Cleo were here · Ben skipped it after 0:42". */
export function momentLine(moment: Moment, nowMs = Date.now()): string {
  const here = moment.listeners.length > 0 ? `${namesLabel(moment.listeners)} ${moment.listeners.length === 1 ? "was" : "were"} here` : "";
  return [sessionLabel(moment.atMs, nowMs), here, endLabel(moment)].filter(Boolean).join(" · ");
}

/** Replays a session in the room; the toast offers putting the old queue back. */
export async function replaySession(session: PastSession): Promise<void> {
  const done = await act<{ count: number; replaced: number }>({ kind: "relive", id: session.id });
  if (!done) return;
  const replaced = done.data?.replaced ?? 0;
  showReplayed(`Replaying ${sessionLabel(session.startMs)}${replaced > 0 ? ` · replaced ${replaced} track${replaced === 1 ? "" : "s"}` : ""}`);
}

/** The toast after a replay (here or /relive in the command box), offering to put the old queue back. */
export function showReplayed(text: string): void {
  showToast(text, {
    durationMs: UNDO_TOAST_MS,
    action: {
      label: "Undo",
      run: () => {
        hideToast(text);
        void act<{ count: number }>({ kind: "undoRelive" }).then((undone) => {
          if (undone) showToast("Put the old queue back", { durationMs: 3000 });
        });
      },
    },
  });
}

/** Today in the viewer's time, as "2026-11-28". */
function todayKey(now = new Date()): string {
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function dismissedToday(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === todayKey();
  } catch {
    return false;
  }
}

/** The session from one year ago today worth a banner, once looked up; null when there's none (or it was dismissed). */
export const anniversary = signal<PastSession | null>(null);

/** Looks for sessions that started on this day a year ago, in the viewer's time. */
export async function findAnniversary(now = new Date()): Promise<void> {
  if (dismissedToday()) {
    anniversary.value = null;
    return;
  }
  const start = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  const reply = await request<{ sessions: PastSession[] }>({ kind: "pastSessions", afterMs: start.getTime(), beforeMs: end.getTime() });
  const sessions = reply.ok ? (reply.data?.sessions ?? []) : [];
  // The biggest one that day.
  anniversary.value = sessions.reduce<PastSession | null>((best, s) => (!best || s.tracks > best.tracks ? s : best), null);
}

/** Hides the banner in this browser for the rest of the day. */
export function dismissAnniversary(): void {
  anniversary.value = null;
  try {
    localStorage.setItem(DISMISSED_KEY, todayKey());
  } catch {
    // Not kept: it hides until the page reloads.
  }
}
