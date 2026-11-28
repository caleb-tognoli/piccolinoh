// A Wrapped page's data (POST /api/wrapped) and how it reads. Links look like
// `/#wrapped/<signed link>`; the browser's saved join tokens go in the body,
// never the URL, and one from the same server adds "you" cards.
// Mirrors src/watchtogether/{wrapped,wrappedApi,calendar}.ts.

export interface WrappedTrack {
  videoId: string;
  title: string;
  author: string;
}

export interface WrappedData {
  period: { kind: "month" | "quarter" | "year"; key: string; label: string; start: number; end: number };
  scope: "server" | "room";
  running: boolean;
  since?: number;
  plays: number;
  playedSec: number;
  tracks: number;
  people: number;
  topTracks: (WrappedTrack & { plays: number })[];
  topArtists: { name: string; plays: number }[];
  topDjs: { name: string; plays: number; finishRate?: number }[];
  topListeners: { name: string; listenedSec: number }[];
  longestSession?: { start: number; end: number; plays: number; room?: string };
  busiestDay?: { day: string; playedSec: number; plays: number };
  peakHour?: { hour: number; share: number };
  firstSong?: WrappedTrack & { startedAt: number; addedBy?: string };
  mostSkipped?: WrappedTrack & { skips: number };
  crowdPleaser?: { name: string; finishRate: number; ended: number };
  mostReplayed?: WrappedTrack & { plays: number; day: string };
}

export interface WrappedYou {
  name: string;
  optedOut: boolean;
  listenedSec: number;
  heard: number;
  topTracks: (WrappedTrack & { plays: number })[];
  topArtists: { name: string; plays: number }[];
  queued: number;
  skips: number;
  rank?: { place: number; of: number };
}

export interface WrappedResponse {
  wrapped: WrappedData;
  timeZone: string;
  guildName?: string;
  channelName?: string;
  you?: WrappedYou;
}

export const WRAPPED_PREFIX = "#wrapped/";

/** The signed link in a `#wrapped/<token>` hash, if that's what it is. */
export function wrappedToken(hash: string): string | undefined {
  return hash.startsWith(WRAPPED_PREFIX) ? hash.slice(WRAPPED_PREFIX.length).trim() || undefined : undefined;
}

/** A failed load; `retry` when trying again could help (a network or server hiccup, not a bad link). */
export class WrappedError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
  ) {
    super(message);
  }
}

export async function fetchWrapped(token: string, joinTokens: string[]): Promise<WrappedResponse> {
  let res: Response;
  try {
    res = await fetch("/api/wrapped", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ t: token, me: joinTokens.slice(0, 20) }),
    });
  } catch {
    throw new WrappedError("Couldn't reach the server. Check your connection and try again.", true);
  }
  const body = (await res.json().catch(() => ({}))) as Partial<WrappedResponse> & { error?: string };
  if (!res.ok || !body.wrapped) throw new WrappedError(body.error ?? "Wrapped isn't available right now.", res.status >= 500);
  return body as WrappedResponse;
}

export function isEmpty(w: WrappedData): boolean {
  return w.plays === 0 && w.playedSec === 0;
}

/** "Nov 27", or "Saturday, November 14" with `long`, in the stats zone. */
export function formatDay(ms: number, zone: string, long = false): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    ...(long ? { weekday: "long", month: "long", day: "numeric" } : { month: "short", day: "numeric" }),
  }).format(ms);
}

/** A "2026-11-14" day key, read as that calendar day. */
export function formatDayKey(day: string, long = true): string {
  const [y, m, d] = day.split("-").map(Number);
  return formatDay(Date.UTC(y!, m! - 1, d!, 12), "UTC", long);
}

/** "9 PM", in the viewer's 12/24-hour style. */
export function formatHour(hour: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" }).format(Date.UTC(2000, 0, 1, hour));
}

/** "So far", "Since Nov 27", "So far, since Nov 27", or nothing. */
export function coverage(w: WrappedData, zone: string): string {
  const parts = [w.running ? "so far" : "", w.since ? `since ${formatDay(w.since, zone)}` : ""].filter(Boolean).join(", ");
  return parts.charAt(0).toUpperCase() + parts.slice(1);
}

/** Hours with one decimal under 10, for the big numbers: "3.5", "42". */
export function hours(sec: number): string {
  const h = sec / 3600;
  return h < 10 ? (Math.round(h * 10) / 10).toLocaleString() : Math.round(h).toLocaleString();
}
