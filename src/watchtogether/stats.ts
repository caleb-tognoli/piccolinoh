// Server and personal stats, read from the play log (plays.ts) over a rolling
// period. Stats are per guild, across all its channels' rooms. Only plays that
// ended count; the one playing now joins once it does. Opted-out people were
// stored as NULL from then on, so they simply don't show. Only works while the
// store has a database open. Replayed plays (pastSessions.ts) count as plays
// and listening, but not toward their adder's picks.
import type { DatabaseSync } from "node:sqlite";
import { isStatsOptedOut } from "./plays.js";

export const PERIODS = ["week", "month", "year", "all"] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = "month";

const PERIOD_DAYS: Record<Period, number | undefined> = { week: 7, month: 30, year: 365, all: undefined };

export const PERIOD_LABELS: Record<Period, string> = {
  week: "last 7 days",
  month: "last 30 days",
  year: "last 365 days",
  all: "all time",
};

/** A play counts when it played at least this long, or finished (short clips count). */
export const COUNTED_PLAY_SEC = 30;
/** The rule as SQL over a `plays` row, for every query that counts plays. */
const COUNTED = `(outcome = 'finished' OR played_sec >= ${COUNTED_PLAY_SEC})`;

/** How many entries each top list has. */
export const TOP = 5;

export interface TopTrack {
  videoId: string;
  title: string;
  author: string;
  plays: number;
}

export interface TopArtist {
  name: string;
  plays: number;
}

export interface TopDj {
  userId: string;
  /** Counted plays of tracks they queued. */
  plays: number;
  /** Finished out of finished plus skipped; undefined when none of theirs ended either way. */
  finishRate?: number;
}

export interface TopListener {
  userId: string;
  listenedSec: number;
}

export interface ServerStats {
  kind: "server";
  period: Period;
  /** Counted plays. */
  plays: number;
  /** Time music played, skipped tracks included. */
  playedSec: number;
  /** Different videos among counted plays. */
  tracks: number;
  /** Named people who had a room open while something played. */
  people: number;
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  topDjs: TopDj[];
  topListeners: TopListener[];
}

export interface PersonalStats {
  kind: "person";
  period: Period;
  userId: string;
  /** Left out with /privacy: only what was recorded before shows. */
  optedOut: boolean;
  /** Play time of tracks that played while they had the room open. */
  listenedSec: number;
  /** Counted plays they were there for. */
  heard: number;
  /** From the plays they were there for. */
  topTracks: TopTrack[];
  topArtists: TopArtist[];
  /** Counted plays of tracks they queued. */
  queued: number;
  finishRate?: number;
  /** Tracks they skipped. */
  skips: number;
}

export type Stats = ServerStats | PersonalStats;

let db: DatabaseSync | undefined;

export function openStats(database: DatabaseSync): void {
  db = database;
}

export function closeStats(): void {
  db = undefined;
}

/** Whether stats can be read (the store has a database open). */
export function statsOpen(): boolean {
  return db !== undefined;
}

function database(): DatabaseSync {
  if (!db) throw new Error("stats need the database");
  return db;
}

/** Start of the period, in ms; 0 for all time. */
export function periodStart(period: Period, nowMs = Date.now()): number {
  const days = PERIOD_DAYS[period];
  return days === undefined ? 0 : nowMs - days * 86_400_000;
}

/** The plays of a guild's period, as a CTE named `p`. Binds guild id, then period start. */
const PERIOD_PLAYS = `WITH p AS (
  SELECT * FROM plays WHERE guild_id = ? AND started_at >= ? AND ended_at IS NOT NULL
)`;

/** "Artist - Topic" and "ArtistVEVO" are YouTube's channels for the same artist. */
export function artistKey(author: string): { key: string; name: string; vevo: boolean } {
  const topicless = author.replace(/\s+-\s+Topic$/i, "").trim();
  const vevo = /vevo$/i.test(topicless) && topicless.length > 4;
  const name = vevo ? topicless.slice(0, -4).trim() : topicless;
  return { key: name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), name, vevo };
}

/** Merges per-channel counts into artists, top first. The shown name is the most played spelling, VEVO ones (no spaces) last. */
export function topArtists(rows: { author: string; plays: number }[], limit = TOP): TopArtist[] {
  const merged = new Map<string, { plays: number; names: { name: string; plays: number; vevo: boolean }[] }>();
  for (const row of rows) {
    const { key, name, vevo } = artistKey(row.author);
    if (!key) continue;
    const entry = merged.get(key) ?? { plays: 0, names: [] };
    entry.plays += row.plays;
    entry.names.push({ name, plays: row.plays, vevo });
    merged.set(key, entry);
  }
  return [...merged.values()]
    .map(({ plays, names }) => {
      names.sort((a, b) => Number(a.vevo) - Number(b.vevo) || b.plays - a.plays);
      return { name: names[0]!.name, plays };
    })
    .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name))
    .slice(0, limit);
}

function rate(finished: number, skipped: number): number | undefined {
  return finished + skipped > 0 ? finished / (finished + skipped) : undefined;
}

interface TrackRow {
  video_id: string;
  title: string;
  author: string;
  plays: number;
}

function tracks(rows: TrackRow[]): TopTrack[] {
  return rows.map((r) => ({ videoId: r.video_id, title: r.title, author: r.author, plays: r.plays }));
}

// The title and author come from the newest play of each video (SQLite takes
// bare columns from the MAX(id) row).
const TOP_TRACKS = (where: string) => `${PERIOD_PLAYS}
  SELECT video_id, title, author, MAX(id) AS newest, COUNT(*) AS plays FROM p
  WHERE ${COUNTED} ${where}
  GROUP BY video_id ORDER BY plays DESC, SUM(played_sec) DESC, newest DESC LIMIT ${TOP}`;

const ARTISTS = (where: string) => `${PERIOD_PLAYS}
  SELECT author, COUNT(*) AS plays FROM p WHERE ${COUNTED} ${where} GROUP BY author`;

export function serverStats(guildId: string, period: Period, nowMs = Date.now()): ServerStats {
  const d = database();
  const args = [guildId, periodStart(period, nowMs)] as const;
  const totals = d
    .prepare(
      `${PERIOD_PLAYS}
       SELECT COALESCE(SUM(${COUNTED}), 0) AS plays, COALESCE(SUM(played_sec), 0) AS played,
              COUNT(DISTINCT CASE WHEN ${COUNTED} THEN video_id END) AS tracks
       FROM p`,
    )
    .get(...args) as { plays: number; played: number; tracks: number };
  const { people } = d
    .prepare(`${PERIOD_PLAYS} SELECT COUNT(DISTINCT l.user_id) AS people FROM play_listeners l JOIN p ON p.id = l.play_id`)
    .get(...args) as { people: number };
  const djs = d
    .prepare(
      `${PERIOD_PLAYS}
       SELECT added_by, SUM(${COUNTED}) AS plays, SUM(outcome = 'finished') AS finished, SUM(outcome = 'skipped') AS skipped
       FROM p WHERE added_by IS NOT NULL AND replayed = 0
       GROUP BY added_by HAVING plays > 0 ORDER BY plays DESC, finished DESC, added_by LIMIT ${TOP}`,
    )
    .all(...args) as { added_by: string; plays: number; finished: number; skipped: number }[];
  const listeners = d
    .prepare(
      `${PERIOD_PLAYS}
       SELECT l.user_id, SUM(p.played_sec) AS sec FROM play_listeners l JOIN p ON p.id = l.play_id
       GROUP BY l.user_id HAVING sec > 0 ORDER BY sec DESC, l.user_id LIMIT ${TOP}`,
    )
    .all(...args) as { user_id: string; sec: number }[];

  return {
    kind: "server",
    period,
    plays: totals.plays,
    playedSec: totals.played,
    tracks: totals.tracks,
    people,
    topTracks: tracks(d.prepare(TOP_TRACKS("")).all(...args) as unknown as TrackRow[]),
    topArtists: topArtists(d.prepare(ARTISTS("")).all(...args) as { author: string; plays: number }[]),
    topDjs: djs.map((r) => {
      const finishRate = rate(r.finished, r.skipped);
      return { userId: r.added_by, plays: r.plays, ...(finishRate === undefined ? {} : { finishRate }) };
    }),
    topListeners: listeners.map((r) => ({ userId: r.user_id, listenedSec: r.sec })),
  };
}

export function personalStats(guildId: string, userId: string, period: Period, nowMs = Date.now()): PersonalStats {
  const d = database();
  const args = [guildId, periodStart(period, nowMs)] as const;
  const heardBy = "AND id IN (SELECT play_id FROM play_listeners WHERE user_id = ?)";
  const listened = d
    .prepare(
      `${PERIOD_PLAYS}
       SELECT COALESCE(SUM(p.played_sec), 0) AS sec, COALESCE(SUM(${COUNTED}), 0) AS heard
       FROM p JOIN play_listeners l ON l.play_id = p.id WHERE l.user_id = ?`,
    )
    .get(...args, userId) as { sec: number; heard: number };
  const queued = d
    .prepare(
      `${PERIOD_PLAYS}
       SELECT COALESCE(SUM(${COUNTED}), 0) AS plays, COALESCE(SUM(outcome = 'finished'), 0) AS finished,
              COALESCE(SUM(outcome = 'skipped'), 0) AS skipped
       FROM p WHERE added_by = ? AND replayed = 0`,
    )
    .get(...args, userId) as { plays: number; finished: number; skipped: number };
  const { skips } = d
    .prepare(`${PERIOD_PLAYS} SELECT COUNT(*) AS skips FROM p WHERE outcome = 'skipped' AND ended_by = ?`)
    .get(...args, userId) as { skips: number };
  const finishRate = rate(queued.finished, queued.skipped);

  return {
    kind: "person",
    period,
    userId,
    optedOut: isStatsOptedOut(guildId, userId),
    listenedSec: listened.sec,
    heard: listened.heard,
    topTracks: tracks(d.prepare(TOP_TRACKS(heardBy)).all(...args, userId) as unknown as TrackRow[]),
    topArtists: topArtists(d.prepare(ARTISTS(heardBy)).all(...args, userId) as { author: string; plays: number }[]),
    queued: queued.plays,
    ...(finishRate === undefined ? {} : { finishRate }),
    skips,
  };
}

// Throwbacks: songs the server loved and hasn't played in a while, for
// /throwback. A song qualifies when it was played (counted) on enough different
// days, rarely skipped, and nobody in the server has played it lately. A song
// whose latest play failed to embed is left out: the video is likely gone.

/** Nobody in the server has played a throwback for at least this long. */
export const THROWBACK_REST_DAYS = 30;
/** A throwback was played (counted) on at least this many different days (UTC). */
export const THROWBACK_MIN_DAYS = 3;
/** And skipped at most this share of the times it finished or was skipped. */
export const THROWBACK_MAX_SKIPPED = 0.25;

export interface Throwback {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  /** Different days it was played on, the weight of its draw. */
  days: number;
}

/**
 * Every song that qualifies, most days first. Only plays before `beforeMs`
 * count toward qualifying (default: all of them); the rest period always
 * counts every play, the one playing now included.
 */
export function throwbackCandidates(guildId: string, opts: { beforeMs?: number; nowMs?: number } = {}): Throwback[] {
  const nowMs = opts.nowMs ?? Date.now();
  const rows = database()
    .prepare(
      `WITH g AS (SELECT * FROM plays WHERE guild_id = ?),
       latest AS (SELECT video_id, outcome FROM g WHERE id IN (SELECT MAX(id) FROM g WHERE ended_at IS NOT NULL GROUP BY video_id))
       SELECT video_id, title, author, duration_sec, MAX(id) AS newest,
              COUNT(DISTINCT CASE WHEN ${COUNTED} THEN date(started_at / 1000, 'unixepoch') END) AS days,
              SUM(outcome = 'finished') AS finished, SUM(outcome = 'skipped') AS skipped
       FROM g
       WHERE ended_at IS NOT NULL AND started_at < ?
         AND video_id NOT IN (SELECT video_id FROM g WHERE started_at >= ?)
         AND video_id NOT IN (SELECT video_id FROM latest WHERE outcome = 'autoSkipped')
       GROUP BY video_id
       HAVING days >= ${THROWBACK_MIN_DAYS} AND skipped <= ${THROWBACK_MAX_SKIPPED} * (finished + skipped)
       ORDER BY days DESC, newest DESC`,
    )
    .all(guildId, opts.beforeMs ?? Number.MAX_SAFE_INTEGER, nowMs - THROWBACK_REST_DAYS * 86_400_000) as {
    video_id: string;
    title: string;
    author: string;
    duration_sec: number;
    days: number;
  }[];
  return rows.map((r) => ({ videoId: r.video_id, title: r.title, author: r.author, durationSec: r.duration_sec, days: r.days }));
}

/**
 * Up to `count` throwbacks, drawn at random with songs played on more days
 * likelier, in the order drawn. Songs in `exclude` (queued or playing) are left out.
 */
export function drawThrowbacks(
  guildId: string,
  count: number,
  opts: { beforeMs?: number; exclude?: Iterable<string>; nowMs?: number; random?: () => number } = {},
): Throwback[] {
  const exclude = new Set(opts.exclude);
  const candidates = throwbackCandidates(guildId, opts).filter((t) => !exclude.has(t.videoId));
  return weightedDraw(candidates, (t) => t.days, count, opts.random);
}

/** A weighted random order without repeats (Efraimidis–Spirakis): each item's key is u^(1/weight). */
export function weightedDraw<T>(items: T[], weight: (item: T) => number, count: number, random = Math.random): T[] {
  return items
    .map((item) => ({ item, key: random() ** (1 / Math.max(weight(item), 1e-9)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, Math.max(0, count))
    .map((k) => k.item);
}

/**
 * A typed date: `2026`, `2026-03` or `2026-03-15` (also with `/`), as the
 * start of that year, month or day in UTC, in ms. Undefined when it isn't one.
 */
export function parseDate(text: string): number | undefined {
  const m = /^\s*(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?\s*$/.exec(text);
  if (!m) return undefined;
  const [year, month, day] = [Number(m[1]), m[2] ? Number(m[2]) : 1, m[3] ? Number(m[3]) : 1];
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? ms : undefined;
}

/** Whether a stats summary has anything in it. */
export function isEmpty(stats: Stats): boolean {
  return stats.kind === "server"
    ? stats.playedSec === 0 && stats.plays === 0
    : stats.listenedSec === 0 && stats.heard === 0 && stats.queued === 0 && stats.skips === 0;
}

/** "45 min", "3.5 h", "120 h". */
export function formatListened(sec: number): string {
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  const h = sec / 3600;
  return h < 10 ? `${(Math.round(h * 10) / 10).toString()} h` : `${Math.round(h)} h`;
}

/** Display names for Discord ids in a guild; the bot provides it. Missing ids are people who left (or unknown). */
export type NameSource = (guildId: string, userIds: string[]) => Promise<Map<string, string>>;

let nameSource: NameSource = async () => new Map();

export function setNameSource(fn: NameSource): void {
  nameSource = fn;
}

export function namesFor(guildId: string, userIds: string[]): Promise<Map<string, string>> {
  return userIds.length === 0 ? Promise.resolve(new Map()) : nameSource(guildId, [...new Set(userIds)]);
}

/** What browsers see of stats: names instead of Discord ids. */
export interface NamedDj extends Omit<TopDj, "userId"> {
  name: string;
}
export interface NamedListener extends Omit<TopListener, "userId"> {
  name: string;
}
export type SiteStats =
  | (Omit<ServerStats, "topDjs" | "topListeners"> & { topDjs: NamedDj[]; topListeners: NamedListener[] })
  | Omit<PersonalStats, "userId">;

/** Shown for someone the guild no longer has. */
export const LEFT_NAME = "someone who left";

export async function statsForBrowser(guildId: string, stats: Stats): Promise<SiteStats> {
  if (stats.kind === "person") {
    const { userId: _id, ...rest } = stats;
    return rest;
  }
  const { topDjs, topListeners, ...rest } = stats;
  const names = await namesFor(guildId, [...topDjs, ...topListeners].map((p) => p.userId));
  const name = (userId: string) => names.get(userId) ?? LEFT_NAME;
  return {
    ...rest,
    topDjs: topDjs.map(({ userId, ...dj }) => ({ name: name(userId), ...dj })),
    topListeners: topListeners.map(({ userId, ...l }) => ({ name: name(userId), ...l })),
  };
}
