import { z } from "zod";

// Browsers get transport controls, queue reordering and queue removal (with
// undo, which only restores a recently removed track), and can turn autoplay
// back on; turning autoplay off goes through the Discord bot. Named browsers
// (a /join link carrying a Discord id) can also add tracks (searches and links),
// use the guild's playlists, and shuffle or clear the queue (with undo) through
// requests, which get a reply; guests can only look at playlists and the
// server's stats.
const browserControlSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("play") }),
  z.object({ kind: z.literal("pause") }),
  z.object({ kind: z.literal("skip") }),
  z.object({ kind: z.literal("seek"), toSec: z.number().min(0) }),
  z.object({ kind: z.literal("skipSegment"), startSec: z.number().min(0) }),
  z.object({ kind: z.literal("remove"), index: z.number().int().min(0) }),
  z.object({ kind: z.literal("restore"), videoId: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("reorder"), from: z.number().int().min(0), to: z.number().int().min(0) }),
  z.object({ kind: z.literal("autoplayOn") }),
]);

const id = z.number().int().min(1);
const videoId = z.string().min(1).max(64);
const index = z.number().int().min(0);
const name = z.string().min(1).max(200);

export const requestSchema = z.discriminatedUnion("kind", [
  /** Follow one playlist's tracks (pushed as `playlist` messages), or none with null. */
  z.object({ kind: z.literal("openPlaylist"), playlistId: id.nullable() }),
  z.object({ kind: z.literal("createPlaylist"), name }),
  z.object({ kind: z.literal("renamePlaylist"), playlistId: id, name }),
  z.object({ kind: z.literal("deletePlaylist"), playlistId: id }),
  z.object({ kind: z.literal("queuePlaylist"), playlistId: id, next: z.boolean(), shuffle: z.boolean() }),
  z.object({ kind: z.literal("queuePlaylistTrack"), playlistId: id, index, videoId, next: z.boolean() }),
  z.object({ kind: z.literal("movePlaylistTrack"), playlistId: id, from: index, to: index, videoId }),
  z.object({ kind: z.literal("removePlaylistTrack"), playlistId: id, index, videoId }),
  z.object({ kind: z.literal("restorePlaylistTrack"), playlistId: id, videoId }),
  /** Videos the room has (playing, queued or played), or this browser's recent lookups. */
  z.object({ kind: z.literal("addToPlaylist"), playlistId: id, videoIds: z.array(videoId).min(1).max(500) }),
  /** Which playlists already hold a video, for the "+ playlist" picker. */
  z.object({ kind: z.literal("playlistsWith"), videoId }),
  /** Search results or a link's video; a playlist or album link is only named until added. */
  z.object({ kind: z.literal("lookup"), query: z.string().trim().min(1).max(300) }),
  /** Queues a video this browser looked up, or one the room has; `now` also skips to it. */
  z.object({ kind: z.literal("enqueueVideo"), videoId, next: z.boolean(), now: z.boolean().optional() }),
  /** Resolves a playlist or album link and queues it, or adds it to a playlist. */
  z.object({
    kind: z.literal("addCollection"),
    query: z.string().trim().min(1).max(300),
    next: z.boolean(),
    /** Queue it in random order (ignored when adding to a playlist). */
    shuffle: z.boolean().optional(),
    playlistId: id.nullable(),
  }),
  /** Shuffle or clear the whole queue; the reply carries `undoId` for undoQueue. */
  z.object({ kind: z.literal("shuffleQueue") }),
  z.object({ kind: z.literal("clearQueue") }),
  /** The commands the site's command box offers (the Discord bot's, minus Discord-only ones). */
  z.object({ kind: z.literal("commands") }),
  /** Runs one of them; `args` are checked against its options on the server. */
  z.object({
    kind: z.literal("command"),
    name: z.string().min(1).max(64),
    args: z.record(z.union([z.string().max(300), z.number(), z.boolean()])),
  }),
  /** The choices for a command's option whose choices depend on the room and the other options so far. */
  z.object({
    kind: z.literal("commandChoices"),
    name: z.string().min(1).max(64),
    option: z.string().min(1).max(64),
    args: z.record(z.union([z.string().max(300), z.number(), z.boolean()])),
  }),
  /** Takes back the latest shuffle or clear, within 30 s. */
  z.object({ kind: z.literal("undoQueue"), undoId: id }),
  /** The guild's stats, or this browser's own (named browsers only), over a period. */
  z.object({
    kind: z.literal("stats"),
    scope: z.enum(["server", "me"]),
    period: z.enum(["week", "month", "year", "all"]),
  }),
  /** Every period with plays in this room (or its whole server), each with its signed Wrapped address. */
  z.object({ kind: z.literal("wrappedLinks"), server: z.boolean() }),
  /** The server's past listening sessions, newest first, that started in [afterMs, beforeMs). */
  z.object({ kind: z.literal("pastSessions"), beforeMs: z.number().optional(), afterMs: z.number().optional() }),
  /** One past session with its tracks as a replay would queue them. */
  z.object({ kind: z.literal("pastSession"), id }),
  /** Replays a past session: its tracks replace the queue, the first starts now. */
  z.object({ kind: z.literal("relive"), id }),
  /** Puts back what the latest replay replaced, while it still can. */
  z.object({ kind: z.literal("undoRelive") }),
]);
export type PlaylistRequest = z.infer<typeof requestSchema>;

export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    sessionId: z.string().min(1),
    joinToken: z.string().min(1).optional(),
    /** A Discord sign-in on the site (accountToken.ts): names the browser when no join token does. */
    accountToken: z.string().min(1).max(2000).optional(),
  }),
  z.object({ type: z.literal("ping"), t0: z.number() }),
  z.object({ type: z.literal("control"), action: browserControlSchema }),
  z.object({ type: z.literal("request"), id: z.number().int(), request: requestSchema }),
  z.object({
    type: z.literal("playbackError"),
    videoId: z.string().min(1).max(64),
    code: z.number().int(),
  }),
  /** The playing track's length as its player reports it, when the room doesn't know it yet. */
  z.object({ type: z.literal("length"), videoId: z.string().min(1).max(64), durationSec: z.number() }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
