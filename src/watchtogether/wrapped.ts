// Wrapped: a calendar month, quarter or year of the play log (plays.ts) as a
// recap, for a whole server or one channel's room. It counts plays the way
// /stats does (stats.ts) and adds moments and superlatives. Opted-out people
// were stored as NULL, so they never show. Only works while the store has a
// database open.
import type { DatabaseSync } from "node:sqlite";
import { type CalendarPeriod, dayKey, monthsBetween, periodsFromMonths, zonedParts } from "./calendar.js";
import { isStatsOptedOut } from "./plays.js";
import {
  COUNTED_PLAY_SEC,
  LEFT_NAME,
  namesFor,
  type TopArtist,
  type TopDj,
  type TopListener,
  type TopTrack,
  TOP,
  topArtists,
} from "./stats.js";

/** A server's plays, or only one room's. */
export interface WrappedScope {
  guildId: string;
  roomId?: string;
}

export interface WrappedTrack {
  videoId: string;
  title: string;
  author: string;
}

/** The longest stretch of music in one room with no break over SESSION_GAP_MS. */
export interface LongestSession {
  start: number;
  end: number;
  plays: number;
  roomId: string;
}

export interface BusiestDay {
  /** "2026-11-14", in the stats time zone. */
  day: string;
  playedSec: number;
  plays: number;
}

export interface PeakHour {
  /** 0–23, in the stats time zone. */
  hour: number;
  /** Its part of all the time played, 0–1. */
  share: number;
}

export interface FirstSong extends WrappedTrack {
  startedAt: number;
  addedBy?: string;
}

export interface MostSkipped extends WrappedTrack {
  skips: number;
}

export interface CrowdPleaser {
  userId: string;
  /** Finished out of finished plus skipped. */
  finishRate: number;
  /** Their tracks that finished or were skipped. */
  ended: number;
}

export interface MostReplayed extends WrappedTrack {
  plays: number;
  day: string;
}

export interface Wrapped {
  period: CalendarPeriod;
  scope: "server" | "room";
  /** The period isn't over yet: this is it so far. */
  running: boolean;
  /** When the log (or the room) started after the period did: its first play. */
  since?: number;
  plays: number;
  playedSec: number;
  tracks: number;
  people: number;
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  topDjs: TopDj[];
  topListeners: TopListener[];
  longestSession?: LongestSession;
  busiestDay?: BusiestDay;
  peakHour?: PeakHour;
  firstSong?: FirstSong;
  mostSkipped?: MostSkipped;
  crowdPleaser?: CrowdPleaser;
  mostReplayed?: MostReplayed;
}

/** One person's part of a Wrapped. */
export interface WrappedYou {
  userId: string;
  optedOut: boolean;
  listenedSec: number;
  heard: number;
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  queued: number;
  skips: number;
  /** Their place among listeners by time listened, when they listened at all. */
  rank?: { place: number; of: number };
}

/** A break longer than this between two tracks ends a listening session. */
export const SESSION_GAP_MS = 15 * 60_000;
/** A crowd-pleaser needs at least this many of their tracks to have finished or been skipped. */
export const CROWD_PLEASER_MIN = 10;
/** Kept for periods that ended at least this long ago; later ones are computed each time. */
const SETTLED_AFTER_MS = 86_400_000;
const CACHE_SIZE = 200;

const COUNTED = `(outcome = 'finished' OR played_sec >= ${COUNTED_PLAY_SEC})`;
/** A scope's plays that ended, in [start, end), as a CTE named `p`. Binds guild, room twice, start, end. */
const PLAYS = `WITH p AS (
  SELECT * FROM plays WHERE guild_id = ? AND (? IS NULL OR room_id = ?)
    AND started_at >= ? AND started_at < ? AND ended_at IS NOT NULL
)`;

let db: DatabaseSync | undefined;
const cache = new Map<string, Wrapped>();

export function openWrapped(database: DatabaseSync): void {
  db = database;
  cache.clear();
}

export function closeWrapped(): void {
  db = undefined;
  cache.clear();
}

export function wrappedOpen(): boolean {
  return db !== undefined;
}

function database(): DatabaseSync {
  if (!db) throw new Error("wrapped needs the database");
  return db;
}

function scopeArgs(scope: WrappedScope): [string, string | null, string | null] {
  const room = scope.roomId ?? null;
  return [scope.guildId, room, room];
}

function rangeArgs(scope: WrappedScope, period: CalendarPeriod) {
  return [...scopeArgs(scope), period.start, period.end] as const;
}

/** The first play in a scope, ever; undefined when there's none. */
function firstPlayAt(scope: WrappedScope): number | undefined {
  const row = database()
    .prepare("SELECT MIN(started_at) AS first FROM plays WHERE guild_id = ? AND (? IS NULL OR room_id = ?)")
    .get(...scopeArgs(scope)) as { first: number | null };
  return row.first ?? undefined;
}

/** The months, quarters and years a scope has plays in, newest first (calendar.ts orders them). */
export function wrappedPeriods(scope: WrappedScope, zone: string, nowMs = Date.now()): CalendarPeriod[] {
  const first = firstPlayAt(scope);
  if (first === undefined) return [];
  const has = database().prepare(
    `SELECT 1 FROM plays WHERE guild_id = ? AND (? IS NULL OR room_id = ?) AND started_at >= ? AND started_at < ? LIMIT 1`,
  );
  const months = monthsBetween(first, nowMs, zone).filter((m) => has.get(...rangeArgs(scope, m)) !== undefined);
  return periodsFromMonths(months, nowMs, zone);
}

interface Row {
  room_id: string;
  video_id: string;
  title: string;
  author: string;
  added_by: string | null;
  /** Queued by replaying a past session: not its adder's pick. */
  replayed: number;
  started_at: number;
  ended_at: number;
  played_sec: number;
  outcome: string | null;
}

const counts = (r: Row) => r.outcome === "finished" || r.played_sec >= COUNTED_PLAY_SEC;
const trackOf = (r: Row): WrappedTrack => ({ videoId: r.video_id, title: r.title, author: r.author });

function top<T>(items: Map<string, T>, score: (t: T) => number, tiebreak: (t: T) => number): T | undefined {
  let best: T | undefined;
  for (const item of items.values()) {
    if (!best || score(item) > score(best) || (score(item) === score(best) && tiebreak(item) > tiebreak(best))) best = item;
  }
  return best;
}

/** Moments and superlatives, from the period's plays in start order. */
function moments(rows: Row[], zone: string): Pick<
  Wrapped,
  "longestSession" | "busiestDay" | "peakHour" | "firstSong" | "mostSkipped" | "crowdPleaser" | "mostReplayed"
> {
  const out: ReturnType<typeof moments> = {};

  // Listening sessions, per room.
  const running = new Map<string, LongestSession>();
  const consider = (s: LongestSession) => {
    const best = out.longestSession;
    if (s.plays >= 2 && (!best || s.end - s.start > best.end - best.start)) out.longestSession = { ...s };
  };
  for (const r of rows) {
    const s = running.get(r.room_id);
    if (s && r.started_at - s.end <= SESSION_GAP_MS) {
      s.end = Math.max(s.end, r.ended_at);
      s.plays++;
    } else {
      if (s) consider(s);
      running.set(r.room_id, { start: r.started_at, end: r.ended_at, plays: 1, roomId: r.room_id });
    }
  }
  for (const s of running.values()) consider(s);

  // Days and hours, by time played.
  const days = new Map<string, BusiestDay>();
  const hours = new Array<number>(24).fill(0);
  let total = 0;
  for (const r of rows) {
    const day = dayKey(r.started_at, zone);
    const d = days.get(day) ?? { day, playedSec: 0, plays: 0 };
    d.playedSec += r.played_sec;
    if (counts(r)) d.plays++;
    days.set(day, d);
    hours[zonedParts(r.started_at, zone).hour]! += r.played_sec;
    total += r.played_sec;
  }
  const busiest = top(days, (d) => d.playedSec, (d) => d.plays);
  if (busiest && busiest.playedSec > 0) out.busiestDay = busiest;
  if (total > 0) {
    const hour = hours.indexOf(Math.max(...hours));
    out.peakHour = { hour, share: hours[hour]! / total };
  }

  const first = rows.find(counts);
  if (first) {
    const addedBy = first.added_by && !first.replayed ? { addedBy: first.added_by } : {};
    out.firstSong = { ...trackOf(first), startedAt: first.started_at, ...addedBy };
  }

  // Skips per track; the newest play names it.
  const skipped = new Map<string, MostSkipped & { last: number }>();
  for (const r of rows) {
    if (r.outcome !== "skipped") continue;
    const s = skipped.get(r.video_id);
    skipped.set(r.video_id, { ...trackOf(r), skips: (s?.skips ?? 0) + 1, last: r.started_at });
  }
  const most = top(skipped, (s) => s.skips, (s) => s.last);
  if (most && most.skips >= 2) {
    const { last: _last, ...rest } = most;
    out.mostSkipped = rest;
  }

  // Whose picks finish rather than get skipped.
  const djs = new Map<string, { userId: string; finished: number; skipped: number }>();
  for (const r of rows) {
    if (!r.added_by || r.replayed || (r.outcome !== "finished" && r.outcome !== "skipped")) continue;
    const d = djs.get(r.added_by) ?? { userId: r.added_by, finished: 0, skipped: 0 };
    if (r.outcome === "finished") d.finished++;
    else d.skipped++;
    djs.set(r.added_by, d);
  }
  const eligible = new Map([...djs].filter(([, d]) => d.finished + d.skipped >= CROWD_PLEASER_MIN));
  const pleaser = top(eligible, (d) => d.finished / (d.finished + d.skipped), (d) => d.finished);
  if (pleaser) {
    const ended = pleaser.finished + pleaser.skipped;
    out.crowdPleaser = { userId: pleaser.userId, finishRate: pleaser.finished / ended, ended };
  }

  // The same track over and over in one day.
  const replays = new Map<string, MostReplayed & { last: number }>();
  for (const r of rows) {
    if (!counts(r)) continue;
    const day = dayKey(r.started_at, zone);
    const key = `${r.video_id}\n${day}`;
    replays.set(key, { ...trackOf(r), day, plays: (replays.get(key)?.plays ?? 0) + 1, last: r.started_at });
  }
  const replayed = top(replays, (r) => r.plays, (r) => r.last);
  if (replayed && replayed.plays >= 2) {
    const { last: _last, ...rest } = replayed;
    out.mostReplayed = rest;
  }

  return out;
}

function computeWrapped(scope: WrappedScope, period: CalendarPeriod, zone: string, nowMs: number): Wrapped {
  const d = database();
  const args = rangeArgs(scope, period);
  const totals = d
    .prepare(
      `${PLAYS}
       SELECT COALESCE(SUM(${COUNTED}), 0) AS plays, COALESCE(SUM(played_sec), 0) AS played,
              COUNT(DISTINCT CASE WHEN ${COUNTED} THEN video_id END) AS tracks
       FROM p`,
    )
    .get(...args) as { plays: number; played: number; tracks: number };
  const { people } = d
    .prepare(`${PLAYS} SELECT COUNT(DISTINCT l.user_id) AS people FROM play_listeners l JOIN p ON p.id = l.play_id`)
    .get(...args) as { people: number };
  const trackRows = d
    .prepare(
      `${PLAYS}
       SELECT video_id, title, author, MAX(id) AS newest, COUNT(*) AS plays FROM p WHERE ${COUNTED}
       GROUP BY video_id ORDER BY plays DESC, SUM(played_sec) DESC, newest DESC LIMIT ${TOP}`,
    )
    .all(...args) as unknown as { video_id: string; title: string; author: string; plays: number }[];
  const artistRows = d
    .prepare(`${PLAYS} SELECT author, COUNT(*) AS plays FROM p WHERE ${COUNTED} GROUP BY author`)
    .all(...args) as { author: string; plays: number }[];
  const djs = d
    .prepare(
      `${PLAYS}
       SELECT added_by, SUM(${COUNTED}) AS plays, SUM(outcome = 'finished') AS finished, SUM(outcome = 'skipped') AS skipped
       FROM p WHERE added_by IS NOT NULL AND replayed = 0
       GROUP BY added_by HAVING plays > 0 ORDER BY plays DESC, finished DESC, added_by LIMIT ${TOP}`,
    )
    .all(...args) as { added_by: string; plays: number; finished: number; skipped: number }[];
  const listeners = d
    .prepare(
      `${PLAYS}
       SELECT l.user_id, SUM(p.played_sec) AS sec FROM play_listeners l JOIN p ON p.id = l.play_id
       GROUP BY l.user_id HAVING sec > 0 ORDER BY sec DESC, l.user_id LIMIT ${TOP}`,
    )
    .all(...args) as { user_id: string; sec: number }[];
  const rows = d
    .prepare(
      `${PLAYS}
       SELECT room_id, video_id, title, author, added_by, replayed, started_at, ended_at, played_sec, outcome
       FROM p ORDER BY started_at, id`,
    )
    .all(...args) as unknown as Row[];

  const first = firstPlayAt(scope);
  return {
    period,
    scope: scope.roomId ? "room" : "server",
    running: nowMs < period.end,
    ...(first !== undefined && first > period.start && first < period.end ? { since: first } : {}),
    plays: totals.plays,
    playedSec: totals.played,
    tracks: totals.tracks,
    people,
    topTracks: trackRows.map((r) => ({ videoId: r.video_id, title: r.title, author: r.author, plays: r.plays })),
    topArtists: topArtists(artistRows),
    topDjs: djs.map((r) => {
      const ended = r.finished + r.skipped;
      return { userId: r.added_by, plays: r.plays, ...(ended > 0 ? { finishRate: r.finished / ended } : {}) };
    }),
    topListeners: listeners.map((r) => ({ userId: r.user_id, listenedSec: r.sec })),
    ...moments(rows, zone),
  };
}

/** A scope's Wrapped for a period. Periods that ended a day ago or more are computed once. */
export function wrapped(scope: WrappedScope, period: CalendarPeriod, zone: string, nowMs = Date.now()): Wrapped {
  const key = `${scope.guildId}:${scope.roomId ?? ""}:${period.key}:${zone}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const result = computeWrapped(scope, period, zone, nowMs);
  if (nowMs >= period.end + SETTLED_AFTER_MS) {
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value!);
    cache.set(key, result);
  }
  return result;
}

/** One person's part of a scope's period. */
export function wrappedYou(scope: WrappedScope, period: CalendarPeriod, userId: string): WrappedYou {
  const d = database();
  const args = rangeArgs(scope, period);
  const heardBy = "AND id IN (SELECT play_id FROM play_listeners WHERE user_id = ?)";
  const listened = d
    .prepare(
      `${PLAYS}
       SELECT COALESCE(SUM(p.played_sec), 0) AS sec, COALESCE(SUM(${COUNTED}), 0) AS heard
       FROM p JOIN play_listeners l ON l.play_id = p.id WHERE l.user_id = ?`,
    )
    .get(...args, userId) as { sec: number; heard: number };
  const { queued } = d
    .prepare(`${PLAYS} SELECT COALESCE(SUM(${COUNTED}), 0) AS queued FROM p WHERE added_by = ? AND replayed = 0`)
    .get(...args, userId) as { queued: number };
  const { skips } = d
    .prepare(`${PLAYS} SELECT COUNT(*) AS skips FROM p WHERE outcome = 'skipped' AND ended_by = ?`)
    .get(...args, userId) as { skips: number };
  const trackRows = d
    .prepare(
      `${PLAYS}
       SELECT video_id, title, author, MAX(id) AS newest, COUNT(*) AS plays FROM p WHERE ${COUNTED} ${heardBy}
       GROUP BY video_id ORDER BY plays DESC, SUM(played_sec) DESC, newest DESC LIMIT ${TOP}`,
    )
    .all(...args, userId) as unknown as { video_id: string; title: string; author: string; plays: number }[];
  const artistRows = d
    .prepare(`${PLAYS} SELECT author, COUNT(*) AS plays FROM p WHERE ${COUNTED} ${heardBy} GROUP BY author`)
    .all(...args, userId) as { author: string; plays: number }[];
  const ranking = d
    .prepare(
      `${PLAYS}
       SELECT l.user_id, SUM(p.played_sec) AS sec FROM play_listeners l JOIN p ON p.id = l.play_id
       GROUP BY l.user_id HAVING sec > 0 ORDER BY sec DESC, l.user_id`,
    )
    .all(...args) as { user_id: string; sec: number }[];
  const place = ranking.findIndex((r) => r.user_id === userId) + 1;

  return {
    userId,
    optedOut: isStatsOptedOut(scope.guildId, userId),
    listenedSec: listened.sec,
    heard: listened.heard,
    topTracks: trackRows.map((r) => ({ videoId: r.video_id, title: r.title, author: r.author, plays: r.plays })),
    topArtists: topArtists(artistRows),
    queued,
    skips,
    ...(place > 0 ? { rank: { place, of: ranking.length } } : {}),
  };
}

/** Whether a Wrapped has anything in it. */
export function wrappedIsEmpty(w: Wrapped): boolean {
  return w.plays === 0 && w.playedSec === 0;
}

// What browsers get: names instead of Discord ids, and no room ids.

export interface SiteWrapped
  extends Omit<Wrapped, "topDjs" | "topListeners" | "firstSong" | "crowdPleaser" | "longestSession"> {
  topDjs: (Omit<TopDj, "userId"> & { name: string })[];
  topListeners: (Omit<TopListener, "userId"> & { name: string })[];
  firstSong?: Omit<FirstSong, "addedBy"> & { addedBy?: string };
  crowdPleaser?: Omit<CrowdPleaser, "userId"> & { name: string };
  longestSession?: Omit<LongestSession, "roomId"> & { room?: string };
}

export type SiteWrappedYou = Omit<WrappedYou, "userId">;

/** Room ids to channel names, for a server-wide longest session. */
function roomName(roomId: string): string | undefined {
  const row = database().prepare("SELECT channel_name FROM rooms WHERE id = ?").get(roomId) as
    | { channel_name: string | null }
    | undefined;
  return row?.channel_name ?? undefined;
}

export async function wrappedForBrowser(guildId: string, w: Wrapped): Promise<SiteWrapped> {
  const ids = [
    ...w.topDjs.map((d) => d.userId),
    ...w.topListeners.map((l) => l.userId),
    ...(w.firstSong?.addedBy ? [w.firstSong.addedBy] : []),
    ...(w.crowdPleaser ? [w.crowdPleaser.userId] : []),
  ];
  const names = await namesFor(guildId, ids);
  const name = (userId: string) => names.get(userId) ?? LEFT_NAME;
  const { topDjs, topListeners, firstSong, crowdPleaser, longestSession, ...rest } = w;
  const room = longestSession && w.scope === "server" ? roomName(longestSession.roomId) : undefined;
  return {
    ...rest,
    topDjs: topDjs.map(({ userId, ...dj }) => ({ name: name(userId), ...dj })),
    topListeners: topListeners.map(({ userId, ...l }) => ({ name: name(userId), ...l })),
    ...(firstSong
      ? {
          firstSong: (({ addedBy, ...song }) => ({ ...song, ...(addedBy ? { addedBy: name(addedBy) } : {}) }))(firstSong),
        }
      : {}),
    ...(crowdPleaser
      ? { crowdPleaser: (({ userId, ...c }) => ({ name: name(userId), ...c }))(crowdPleaser) }
      : {}),
    ...(longestSession
      ? { longestSession: (({ roomId: _r, ...s }) => ({ ...s, ...(room ? { room } : {}) }))(longestSession) }
      : {}),
  };
}

export function youForBrowser(you: WrappedYou): SiteWrappedYou {
  const { userId: _id, ...rest } = you;
  return rest;
}
