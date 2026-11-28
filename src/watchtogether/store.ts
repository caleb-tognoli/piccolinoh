// Rooms by id and by Discord text channel (a thread counts as its own
// channel). With a database open (openStore), every room and its live state is
// saved there and reloaded on the next start, so room ids and join links
// survive restarts. Without one (tests) rooms live in memory only.
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { transaction } from "../db.js";
import { logger } from "../logger.js";
import { closePlays, currentPlayId, dropPlay, endPlay, endUnclaimedPlays, openPlays, resumePlay } from "./plays.js";
import { stopIdle } from "./idle.js";
import { closePlaylists, forgetGuildPlaylists, openPlaylists } from "./playlists.js";
import { closeMedia, openMedia } from "./media.js";
import { closeStats, openStats } from "./stats.js";
import { closeWrapped, openWrapped } from "./wrapped.js";
import { closePastSessions, openPastSessions } from "./pastSessions.js";
import { closeSettings, forgetGuildSettings, openSettings } from "./settings.js";
import { createSession, notifySessionChange, onSessionChange, plainTrack, type Session } from "./session.js";
import { derivePosition } from "./timeline.js";

const sessionsById = new Map<string, Session>();
const sessionsByChannel = new Map<string, Session>();
/** A guild's room from before rooms per channel, until a channel takes it over. */
const unclaimedByGuild = new Map<string, Session>();

/** How long after a change a room's state is written, so bursts of changes save once. */
export const SAVE_DELAY_MS = 1_000;

let db: DatabaseSync | undefined;
let unsubscribe: (() => void) | undefined;
const dirty = new Set<Session>();
let saveTimer: NodeJS.Timeout | undefined;

const trackSchema = z.object({
  videoId: z.string().min(1),
  title: z.string(),
  author: z.string(),
  durationSec: z.number().min(0),
  startSec: z.number().min(0).optional(),
  addedBy: z.object({ userId: z.string().min(1), name: z.string() }).optional(),
  fromPlaylist: z.object({ id: z.number().int(), name: z.string() }).optional(),
  replay: z
    .object({
      sessionStartMs: z.number(),
      atMs: z.number(),
      listeners: z.array(z.string()),
      end: z.discriminatedUnion("how", [
        z.object({ how: z.literal("finished") }),
        z.object({ how: z.literal("skipped"), by: z.string().optional(), playedSec: z.number() }),
        z.object({ how: z.literal("interrupted"), playedSec: z.number() }),
      ]),
    })
    .optional(),
});

/** What is kept of a room between runs. Playback comes back paused where it was. */
const savedStateSchema = z.object({
  epoch: z.number().int().min(0),
  autoplay: z.boolean(),
  current: trackSchema
    .extend({ positionSec: z.number().min(0), /** Its open row in the play log. */ playId: z.number().int().optional() })
    .optional(),
  queue: z.array(trackSchema),
  history: z.array(
    trackSchema.extend({
      endedAtMs: z.number().optional(),
      end: z
        .discriminatedUnion("how", [
          z.object({ how: z.literal("finished") }),
          z.object({ how: z.literal("skipped"), by: z.string().optional() }),
          z.object({ how: z.literal("autoSkipped") }),
        ])
        .optional(),
    }),
  ),
});
type SavedState = z.infer<typeof savedStateSchema>;

export function getSession(id: string): Session | undefined {
  return sessionsById.get(id);
}

/** Every open room. */
export function allSessions(): Session[] {
  return [...sessionsById.values()];
}

/** Every open room in a guild (they share its playlists). */
export function sessionsForGuild(guildId: string): Session[] {
  return [...sessionsById.values()].filter((s) => s.guildId === guildId);
}

/**
 * The room of a text channel or thread, made on first use. The guild's room
 * from before rooms per channel, if it still has one, becomes this channel's.
 * `channelName` keeps the room's "#name" current.
 */
export function getOrCreateRoom(guildId: string, channelId: string, channelName?: string): Session {
  const existing = sessionsByChannel.get(channelId);
  if (existing) {
    if (channelName !== undefined) renameRoom(channelId, channelName);
    return existing;
  }
  const unclaimed = unclaimedByGuild.get(guildId);
  if (unclaimed) {
    unclaimedByGuild.delete(guildId);
    claim(unclaimed, channelId, channelName);
    sessionsByChannel.set(channelId, unclaimed);
    db?.prepare("UPDATE rooms SET channel_id = ?, channel_name = ? WHERE id = ?").run(channelId, channelName ?? null, unclaimed.id);
    logger.info({ roomId: unclaimed.id, guildId, channelId }, "store: a channel took over the guild's room");
    notifySessionChange(unclaimed);
    return unclaimed;
  }
  const session = createSession(guildId);
  claim(session, channelId, channelName);
  db
    ?.prepare("INSERT INTO rooms (id, guild_id, channel_id, channel_name, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(session.id, guildId, channelId, channelName ?? null, Date.now());
  add(session);
  return session;
}

/** A channel was renamed: its room, if it has one, shows the new name. */
export function renameRoom(channelId: string, channelName: string): void {
  const session = sessionsByChannel.get(channelId);
  if (!session || session.channelName === channelName) return;
  session.channelName = channelName;
  db?.prepare("UPDATE rooms SET channel_name = ? WHERE id = ?").run(channelName, session.id);
  notifySessionChange(session);
}

/**
 * The channel was deleted: its room closes (browsers disconnected, playback
 * and queue gone) but its row stays, so what played there still counts in
 * stats. Returns the closed room, if there was one.
 */
export function closeRoom(channelId: string): Session | undefined {
  const session = sessionsByChannel.get(channelId);
  if (!session) return undefined;
  remove(session, "channel deleted");
  endPlay(session);
  db?.prepare("UPDATE rooms SET closed_at = ? WHERE id = ?").run(Date.now(), session.id);
  db?.prepare("DELETE FROM room_state WHERE room_id = ?").run(session.id);
  return session;
}

/** Browsers connected across every session. */
export function connectedBrowsers(): number {
  let count = 0;
  for (const session of sessionsById.values()) count += session.clients.size;
  return count;
}

/** Loads every saved room from `database` and saves rooms there from now on. */
export function openStore(database: DatabaseSync): void {
  if (db) throw new Error("store already open");
  db = database;
  openPlays(db);
  openPlaylists(db);
  openStats(db);
  openWrapped(db);
  openPastSessions(db);
  openMedia(db);
  openSettings(db);
  const rows = db
    .prepare(
      `SELECT r.id, r.guild_id, r.channel_id, r.channel_name, s.state FROM rooms r
       LEFT JOIN room_state s ON s.room_id = r.id
       WHERE r.closed_at IS NULL`,
    )
    .all() as { id: string; guild_id: string; channel_id: string | null; channel_name: string | null; state: string | null }[];
  for (const row of rows) {
    const session = restore(row.id, row.guild_id, row.state);
    if (row.channel_id !== null) claim(session, row.channel_id, row.channel_name ?? undefined);
    add(session);
  }
  endUnclaimedPlays();
  unsubscribe = onSessionChange(markDirty);
  logger.info({ rooms: rows.length }, "store: rooms loaded");
}

/** Saves every room (positions included) and lets go of the database and all rooms. */
export function closeStore(): void {
  if (!db) return;
  save([...sessionsById.values()]);
  closePlays(true);
  detach();
  drop();
}

/** The bot left `guildId`: closes its rooms and deletes everything kept about them, play log and playlists included. */
export function forgetGuild(guildId: string): void {
  for (const session of sessionsForGuild(guildId)) {
    remove(session, "room closed");
    dropPlay(session);
  }
  db?.prepare("DELETE FROM rooms WHERE guild_id = ?").run(guildId);
  db?.prepare("DELETE FROM stats_optouts WHERE guild_id = ?").run(guildId);
  forgetGuildPlaylists(guildId);
  forgetGuildSettings(guildId);
}

/** Test helper: drops every session, stopping timers and closing sockets, without saving. */
export function resetStore(): void {
  for (const session of sessionsById.values()) {
    for (const ws of session.clients) ws.close(1000, "session destroyed");
  }
  closePlays(false);
  detach();
  drop();
}

function claim(session: Session, channelId: string, channelName: string | undefined): void {
  session.channelId = channelId;
  if (channelName !== undefined) session.channelName = channelName;
}

function add(session: Session): void {
  sessionsById.set(session.id, session);
  if (session.channelId !== undefined) sessionsByChannel.set(session.channelId, session);
  else unclaimedByGuild.set(session.guildId, session);
}

/** Takes a room out of the store: stops its timer, disconnects its browsers and forgets unsaved changes. */
function remove(session: Session, reason: string): void {
  clearTimeout(session.advanceTimer);
  stopIdle(session);
  for (const ws of session.clients) ws.close(1000, reason);
  sessionsById.delete(session.id);
  if (session.channelId !== undefined) sessionsByChannel.delete(session.channelId);
  if (unclaimedByGuild.get(session.guildId) === session) unclaimedByGuild.delete(session.guildId);
  dirty.delete(session);
}

function detach(): void {
  closePlaylists();
  closeStats();
  closeWrapped();
  closePastSessions();
  closeMedia();
  closeSettings();
  unsubscribe?.();
  unsubscribe = undefined;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  dirty.clear();
  db = undefined;
}

function drop(): void {
  for (const session of sessionsById.values()) clearTimeout(session.advanceTimer);
  sessionsById.clear();
  sessionsByChannel.clear();
  unclaimedByGuild.clear();
}

function markDirty(session: Session): void {
  if (!db || sessionsById.get(session.id) !== session) return;
  dirty.add(session);
  saveTimer ??= setTimeout(() => {
    saveTimer = undefined;
    const sessions = [...dirty];
    dirty.clear();
    save(sessions);
  }, SAVE_DELAY_MS);
}

function save(sessions: Session[]): void {
  if (!db || sessions.length === 0) return;
  const upsert = db.prepare(
    `INSERT INTO room_state (room_id, state, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (room_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
  );
  const now = Date.now();
  try {
    transaction(db, () => {
      for (const session of sessions) upsert.run(session.id, JSON.stringify(toSaved(session, now)), now);
    });
  } catch (err) {
    logger.error({ err, rooms: sessions.length }, "store: failed to save rooms");
  }
}

function toSaved(session: Session, nowMs: number): SavedState {
  const { epoch, autoplay, queue, history, current } = session;
  if (!current) return { epoch, autoplay, queue, history };
  const track = plainTrack(current);
  const positionSec = Math.min(Math.max(0, derivePosition(session, nowMs)), current.durationSec);
  const playId = currentPlayId(session);
  return { epoch, autoplay, queue, history, current: { ...track, positionSec, ...(playId ? { playId } : {}) } };
}

function restore(id: string, guildId: string, json: string | null): Session {
  const session = createSession(guildId, id);
  if (json == null) return session;
  let saved: SavedState;
  try {
    saved = savedStateSchema.parse(JSON.parse(json));
  } catch (err) {
    logger.warn({ err, roomId: id, guildId }, "store: saved room state unreadable, starting it empty");
    return session;
  }
  // A new epoch, so browsers still holding the last run's state drop it.
  session.epoch = saved.epoch + 1;
  session.autoplay = saved.autoplay;
  session.queue = saved.queue;
  session.history = saved.history;
  if (saved.current) {
    const { positionSec, playId, ...track } = saved.current;
    session.current = { ...track, startedAtServerMs: Date.now() - positionSec * 1000, pausedAtPositionSec: positionSec };
    if (playId !== undefined) resumePlay(session, playId);
  }
  return session;
}
