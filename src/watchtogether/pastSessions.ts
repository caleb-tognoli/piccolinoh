// Past listening sessions, cut from the play log (plays.ts), so a room can
// relive one: its tracks replace the queue in their original order, each
// carrying how it went then (a Moment). A session is a run of plays anywhere in
// a server with no break longer than SESSION_GAP_MS. Replayed plays count like
// any other. Tracks that couldn't play then are left out of a replay. Only works
// while the store has a database open.
import type { DatabaseSync } from "node:sqlite";
import { applyControl, type ControlOptions } from "./control.js";
import { refusal } from "./rights.js";
import type { LastAction, Moment, MomentEnd, Session, Track } from "./session.js";
import { LEFT_NAME, namesFor } from "./stats.js";

/** A break this long or longer ends a session. */
export const SESSION_GAP_MS = 4 * 3_600_000;
/** Sessions with fewer tracks than this aren't offered. */
export const MIN_TRACKS = 3;
/** How many sessions a listing gives at most. */
export const PAGE_SIZE = 20;
/** How many listeners a session's summary names. */
const NAMED_PEOPLE = 5;

export interface PastSession {
  /** The id of its first play: stable, and unique across servers. */
  id: number;
  startMs: number;
  /** When its last track stopped. */
  endMs: number;
  /** Tracks a replay would queue (those that played then). */
  tracks: number;
  /** Time music played, skips included. */
  playedSec: number;
  /** Its first track's title. */
  opener: string;
  /** Discord ids of the named people who had a room open, most listening first. */
  people: string[];
  /** How many named people that was in all. */
  peopleCount: number;
}

/** One play of a past session, with Discord ids. */
export interface PastPlay {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  addedBy?: string;
  atMs: number;
  listeners: string[];
  end: { how: "finished" } | { how: "skipped"; by?: string; playedSec: number } | { how: "interrupted"; playedSec: number };
}

interface Row {
  id: number;
  video_id: string;
  title: string;
  author: string;
  duration_sec: number;
  added_by: string | null;
  started_at: number;
  ended_at: number | null;
  played_sec: number;
  outcome: string | null;
  ended_by: string | null;
}

interface Cut {
  rows: Row[];
  startMs: number;
  endMs: number;
  /** A play in it hasn't ended yet. */
  open: boolean;
}

let db: DatabaseSync | undefined;

export function openPastSessions(database: DatabaseSync): void {
  db = database;
}

export function closePastSessions(): void {
  db = undefined;
}

export function pastSessionsOpen(): boolean {
  return db !== undefined;
}

function database(): DatabaseSync {
  if (!db) throw new Error("past sessions need the database");
  return db;
}

/** Every session of a guild, oldest first. */
function cutSessions(guildId: string): Cut[] {
  const rows = database()
    .prepare(
      `SELECT id, video_id, title, author, duration_sec, added_by, started_at, ended_at, played_sec, outcome, ended_by
       FROM plays WHERE guild_id = ? ORDER BY started_at, id`,
    )
    .all(guildId) as unknown as Row[];
  const cuts: Cut[] = [];
  let cut: Cut | undefined;
  for (const row of rows) {
    if (!cut || row.started_at - cut.endMs >= SESSION_GAP_MS) {
      cut = { rows: [], startMs: row.started_at, endMs: row.started_at, open: false };
      cuts.push(cut);
    }
    cut.rows.push(row);
    cut.endMs = Math.max(cut.endMs, row.ended_at ?? row.started_at);
    if (row.ended_at === null) cut.open = true;
  }
  return cuts;
}

/** Plays a replay queues: those that could play then. */
const replayable = (rows: Row[]) => rows.filter((r) => r.outcome !== "autoSkipped" && r.ended_at !== null);

/** Over, and big enough to offer: the session still going (a play open, or one within the gap) isn't. */
function offered(cut: Cut, nowMs: number): boolean {
  return !cut.open && nowMs - cut.endMs >= SESSION_GAP_MS && replayable(cut.rows).length >= MIN_TRACKS;
}

function listenersOf(playIds: number[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  if (playIds.length === 0) return out;
  const rows = database()
    .prepare("SELECT play_id, user_id FROM play_listeners WHERE play_id IN (SELECT value FROM json_each(?)) ORDER BY user_id")
    .all(JSON.stringify(playIds)) as { play_id: number; user_id: string }[];
  for (const r of rows) out.set(r.play_id, [...(out.get(r.play_id) ?? []), r.user_id]);
  return out;
}

function summarize(cut: Cut): PastSession {
  const tracks = replayable(cut.rows);
  const listeners = listenersOf(cut.rows.map((r) => r.id));
  const time = new Map<string, number>();
  for (const row of cut.rows) {
    for (const userId of listeners.get(row.id) ?? []) time.set(userId, (time.get(userId) ?? 0) + row.played_sec);
  }
  const people = [...time].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([userId]) => userId);
  return {
    id: cut.rows[0]!.id,
    startMs: cut.startMs,
    endMs: cut.endMs,
    tracks: tracks.length,
    playedSec: cut.rows.reduce((sum, r) => sum + r.played_sec, 0),
    opener: tracks[0]?.title ?? cut.rows[0]!.title,
    people: people.slice(0, NAMED_PEOPLE),
    peopleCount: people.length,
  };
}

/**
 * A guild's sessions, newest first: those that started before `beforeMs`
 * (exclusive) and at or after `afterMs`, at most `limit`. `more` says whether
 * older ones are left.
 */
export function listPastSessions(
  guildId: string,
  opts: { beforeMs?: number; afterMs?: number; limit?: number; nowMs?: number } = {},
): { sessions: PastSession[]; more: boolean } {
  const nowMs = opts.nowMs ?? Date.now();
  const limit = opts.limit ?? PAGE_SIZE;
  const matching = cutSessions(guildId)
    .filter((c) => offered(c, nowMs))
    .filter((c) => (opts.beforeMs === undefined || c.startMs < opts.beforeMs) && (opts.afterMs === undefined || c.startMs >= opts.afterMs))
    .reverse();
  return { sessions: matching.slice(0, limit).map(summarize), more: matching.length > limit };
}

/** One session and its plays in order, by id; undefined when it isn't one of the guild's offered sessions. */
export function pastSession(guildId: string, id: number, nowMs = Date.now()): { session: PastSession; plays: PastPlay[] } | undefined {
  const cut = cutSessions(guildId).find((c) => c.rows[0]!.id === id);
  if (!cut || !offered(cut, nowMs)) return undefined;
  const rows = replayable(cut.rows);
  const listeners = listenersOf(rows.map((r) => r.id));
  const plays = rows.map((r): PastPlay => {
    const end: PastPlay["end"] =
      r.outcome === "skipped"
        ? { how: "skipped", ...(r.ended_by ? { by: r.ended_by } : {}), playedSec: r.played_sec }
        : r.outcome === "interrupted"
          ? { how: "interrupted", playedSec: r.played_sec }
          : { how: "finished" };
    return {
      videoId: r.video_id,
      title: r.title,
      author: r.author,
      durationSec: r.duration_sec,
      ...(r.added_by ? { addedBy: r.added_by } : {}),
      atMs: r.started_at,
      listeners: listeners.get(r.id) ?? [],
      end,
    };
  });
  return { session: summarize(cut), plays };
}

/** Everyone a session and its plays mention, for one names lookup. */
function mentioned(session: PastSession, plays: PastPlay[]): string[] {
  const ids = [...session.people];
  for (const p of plays) {
    if (p.addedBy) ids.push(p.addedBy);
    if (p.end.how === "skipped" && p.end.by) ids.push(p.end.by);
    ids.push(...p.listeners);
  }
  return ids;
}

/** The tracks a replay queues: each by its original adder, with how it went then. */
export async function replayTracks(guildId: string, session: PastSession, plays: PastPlay[]): Promise<Track[]> {
  const names = await namesFor(guildId, mentioned(session, plays));
  const name = (userId: string) => names.get(userId) ?? LEFT_NAME;
  return plays.map((p) => {
    const end: MomentEnd =
      p.end.how === "skipped"
        ? { how: "skipped", ...(p.end.by ? { by: name(p.end.by) } : {}), playedSec: p.end.playedSec }
        : p.end;
    const replay: Moment = { sessionStartMs: session.startMs, atMs: p.atMs, listeners: p.listeners.map(name), end };
    return {
      videoId: p.videoId,
      title: p.title,
      author: p.author,
      durationSec: p.durationSec,
      ...(p.addedBy ? { addedBy: { userId: p.addedBy, name: name(p.addedBy) } } : {}),
      replay,
    };
  });
}

/** What browsers see of a session: names instead of Discord ids. */
export interface NamedPastSession extends Omit<PastSession, "people"> {
  people: string[];
}

export async function sessionsForBrowser(guildId: string, sessions: PastSession[]): Promise<NamedPastSession[]> {
  const names = await namesFor(guildId, sessions.flatMap((s) => s.people));
  return sessions.map((s) => ({ ...s, people: s.people.map((id) => names.get(id) ?? LEFT_NAME) }));
}

/** Shown when a session isn't offered (anymore). */
export const GONE = "That session isn't available to replay.";
export const TOO_LATE = "Too late to undo the replay.";

/** Replays session `id` in `room`, replacing its queue: an error message, or what was done. */
export async function relive(room: Session, id: number, opts: ControlOptions): Promise<string | LastAction> {
  if (!pastSessionsOpen()) return "Past sessions aren't available right now.";
  // Checked before the slow part; replaying and undoing one fall under the same rule.
  const refused = refusal(room, { kind: "unrelive" }, opts.actor);
  if (refused) return refused;
  const found = pastSession(room.guildId, id);
  if (!found) return GONE;
  const tracks = await replayTracks(room.guildId, found.session, found.plays);
  return applyControl(room, { kind: "relive", tracks, startMs: found.session.startMs }, opts) ?? GONE;
}

/** Undoes the room's latest replay: an error message, or what was done. */
export function unrelive(room: Session, opts: ControlOptions): string | LastAction {
  const refused = refusal(room, { kind: "unrelive" }, opts.actor);
  if (refused) return refused;
  return applyControl(room, { kind: "unrelive" }, opts) ?? TOO_LATE;
}
