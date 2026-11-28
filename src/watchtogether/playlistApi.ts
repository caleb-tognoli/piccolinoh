// The site's requests: guild playlists, adding tracks (searches and links) and stats,
// each answered with a reply. Only named browsers (a /join link with a Discord
// id) may change anything. What browsers see of a playlist leaves out Discord ids.
import { commandService } from "./commandService.js";
import { applyControl } from "./control.js";
import {
  checkEmbeddable,
  type LookupEntry,
  lookupService,
  LOOKUPS_PER_MINUTE,
  oneAtATime,
  remember,
  SEARCH_RESULTS,
  takeLookup,
} from "./lookups.js";
import {
  addTracksTo,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  listPlaylists,
  moveTrack,
  type Playlist,
  type PlaylistSummary,
  playlistsWith,
  queuePlaylist,
  queueable,
  removeTrack,
  renamePlaylist,
  restoreTrack,
  shuffled,
} from "./playlists.js";
import type { PlaylistRequest } from "./protocol.js";
import { undoQueue } from "./queueUndo.js";
import { type Actor, refusal } from "./rights.js";
import { emitAction, type LastAction, plainTrack, type Session, type Track } from "./session.js";
import { personalStats, serverStats, statsForBrowser, statsOpen } from "./stats.js";
import {
  listPastSessions,
  pastSession,
  pastSessionsOpen,
  relive,
  replayTracks,
  sessionsForBrowser,
  unrelive,
} from "./pastSessions.js";
import { wrappedOpen } from "./wrapped.js";
import { roomWrappedLinks, WRAPPED_UNAVAILABLE } from "./wrappedLinks.js";

/** Who sent a request, from their socket. */
export interface Caller {
  session: Session;
  /** Display name from the join link. */
  name?: string;
  /** Discord user id from the join link; required to change anything. */
  userId?: string;
  /** Videos this browser looked up lately, by id, so it can add them by id. */
  lookups?: Map<string, LookupEntry>;
  /** Who they are to the DJ rules (rights.ts). */
  actor?: Actor;
}

export type Reply = { ok: true; data?: unknown } | { ok: false; error: string };

/** A playlist as browsers see it. */
export interface PlaylistDetail {
  id: number;
  name: string;
  tracks: { videoId: string; title: string; author: string; durationSec: number }[];
}

export const NAMED_ONLY = "Open your /join link from Discord to use playlists.";

export function playlistSummaries(guildId: string): PlaylistSummary[] {
  return listPlaylists(guildId);
}

export function playlistDetail(playlist: Playlist): PlaylistDetail {
  return {
    id: playlist.id,
    name: playlist.name,
    tracks: playlist.tracks.map(({ videoId, title, author, durationSec }) => ({ videoId, title, author, durationSec })),
  };
}

/** Error messages are written for Discord; browsers get them without the bold markers. */
function fail(message: string): Reply {
  return { ok: false, error: message.replace(/\*\*/g, "") };
}

const ok = (data?: unknown): Reply => (data === undefined ? { ok: true } : { ok: true, data });

/** The guild's playlist `id`, or undefined (missing, or another guild's). */
function own(caller: Caller, id: number): Playlist | undefined {
  const playlist = getPlaylist(id);
  return playlist?.guildId === caller.session.guildId ? playlist : undefined;
}

/**
 * Videos the caller may add by id: what the room has (already playable), then
 * their own lookups (checked for embedding first).
 */
async function known(caller: Caller, ids: string[]): Promise<{ tracks: Track[]; blocked: number }> {
  const { current, queue, history } = caller.session;
  const room = new Map<string, Track>();
  for (const t of [...history, ...queue]) room.set(t.videoId, t);
  if (current) room.set(current.videoId, plainTrack(current));
  const found = await Promise.all(
    ids.map(async (id) => {
      const inRoom = room.get(id);
      if (inRoom) return { track: inRoom, ok: true };
      const entry = caller.lookups?.get(id);
      if (!entry) return undefined;
      return { track: entry.track, ok: await checkEmbeddable(entry) };
    }),
  );
  const present = found.filter((f) => f !== undefined);
  return { tracks: present.filter((f) => f.ok).map((f) => f.track), blocked: present.filter((f) => !f.ok).length };
}

const BLOCKED = "Its owner doesn't allow playing it on other sites.";
const SLOW_DOWN = `Slow down: ${LOOKUPS_PER_MINUTE} searches a minute.`;

/** A search or link typed into an Add box. */
async function lookup(caller: Caller, userId: string, query: string): Promise<Reply> {
  const service = lookupService();
  if (!service) return fail("Searching isn't available right now.");
  const input = service.classify(query);
  if (input.kind === "unsupported") return fail(input.message);
  // Playlists and albums are only named here; resolving them waits for Add.
  if (input.kind === "collection") return ok({ kind: "collection", label: input.label, query });
  if (!takeLookup(userId)) return fail(SLOW_DOWN);
  if (input.kind === "video") {
    const resolved = await service.resolve(query);
    if (!resolved.ok) return fail(resolved.message);
    if (caller.lookups) remember(caller.lookups, resolved.tracks, true);
    return ok({ kind: "videos", tracks: resolved.tracks });
  }
  const tracks = await service.search(query, SEARCH_RESULTS);
  if (caller.lookups) remember(caller.lookups, tracks);
  return ok({ kind: "videos", tracks });
}

/** A playlist or album link, resolved when someone adds it. */
async function addCollection(
  caller: Caller,
  userId: string,
  request: { query: string; next: boolean; shuffle?: boolean | undefined; playlistId: number | null },
): Promise<Reply> {
  const service = lookupService();
  if (!service) return fail("Searching isn't available right now.");
  const target = request.playlistId === null ? undefined : own(caller, request.playlistId);
  if (request.playlistId !== null && !target) return fail("That playlist was deleted.");
  if (!takeLookup(userId)) return fail(SLOW_DOWN);
  const resolved = await oneAtATime(() => service.resolve(request.query));
  if (!resolved.ok) return fail(resolved.message);
  const dropped = resolved.dropped ? { dropped: resolved.dropped } : {};
  if (target) {
    const added = addTracksTo(target.id, resolved.tracks, userId);
    if (typeof added === "string") return fail(added);
    return ok({
      added: added.added,
      duplicates: added.duplicates,
      overflow: added.overflow,
      name: added.playlist.name,
      ...dropped,
    });
  }
  applyControl(
    caller.session,
    { kind: "enqueue", tracks: request.shuffle ? shuffled(resolved.tracks) : resolved.tracks, next: request.next },
    { ...by(caller), ...(resolved.playlistName ? { label: resolved.playlistName } : {}) },
  );
  return ok({ added: resolved.tracks.length, ...(resolved.playlistName ? { name: resolved.playlistName } : {}), ...dropped });
}

function by(caller: Caller) {
  return {
    ...(caller.name ? { by: caller.name } : {}),
    ...(caller.userId ? { userId: caller.userId } : {}),
    ...(caller.actor ? { actor: caller.actor } : {}),
  };
}

/** Answers a request. `follow` switches which playlist's tracks this browser is sent. */
export async function handlePlaylistRequest(
  caller: Caller,
  request: PlaylistRequest,
  follow: (id: number | null) => void,
): Promise<Reply> {
  if (request.kind === "openPlaylist") {
    if (request.playlistId === null) {
      follow(null);
      return ok();
    }
    const playlist = own(caller, request.playlistId);
    if (!playlist) return fail("That playlist was deleted.");
    follow(playlist.id);
    return ok(playlistDetail(playlist));
  }

  if (request.kind === "stats") {
    if (!statsOpen()) return fail("Stats aren't available right now.");
    const { guildId } = caller.session;
    if (request.scope === "server") return ok(await statsForBrowser(guildId, serverStats(guildId, request.period)));
    if (!caller.userId) return fail("Open your /join link from Discord to see your own stats.");
    return ok(await statsForBrowser(guildId, personalStats(guildId, caller.userId, request.period)));
  }

  if (request.kind === "wrappedLinks") {
    if (!wrappedOpen()) return fail(WRAPPED_UNAVAILABLE);
    return ok({ links: roomWrappedLinks(caller.session, request.server) });
  }

  if (request.kind === "commands" || request.kind === "command" || request.kind === "commandChoices") {
    const service = commandService();
    if (!service) return fail("Commands aren't available right now.");
    if (request.kind === "commands") return ok({ commands: service.list() });
    if (request.kind === "commandChoices") {
      const found = await service.choices(caller, request.name, request.option, request.args);
      return found.ok ? ok({ choices: found.choices }) : fail(found.error);
    }
    const reply = await service.run(caller, request.name, request.args);
    if (!reply.ok) return fail(reply.error);
    const { ok: _ok, ...data } = reply;
    return ok(data);
  }

  if (request.kind === "pastSessions" || request.kind === "pastSession") {
    if (!pastSessionsOpen()) return fail("Past sessions aren't available right now.");
    const { guildId } = caller.session;
    if (request.kind === "pastSessions") {
      const { sessions, more } = listPastSessions(guildId, {
        ...(request.beforeMs === undefined ? {} : { beforeMs: request.beforeMs }),
        ...(request.afterMs === undefined ? {} : { afterMs: request.afterMs }),
      });
      return ok({ sessions: await sessionsForBrowser(guildId, sessions), more });
    }
    const found = pastSession(guildId, request.id);
    if (!found) return fail("That session isn't available to replay.");
    const [session] = await sessionsForBrowser(guildId, [found.session]);
    return ok({ session, tracks: await replayTracks(guildId, found.session, found.plays) });
  }

  const userId = caller.userId;
  if (!userId) return fail(NAMED_ONLY);

  if (request.kind === "relive" || request.kind === "undoRelive") {
    const outcome = request.kind === "relive" ? await relive(caller.session, request.id, by(caller)) : unrelive(caller.session, by(caller));
    if (typeof outcome === "string") return fail(outcome);
    if (outcome.kind === "relive") return ok({ count: outcome.count, replaced: outcome.replaced });
    return ok(outcome.kind === "unrelive" ? { count: outcome.count } : undefined);
  }
  const { session } = caller;

  if (request.kind === "createPlaylist") {
    const made = createPlaylist(session.guildId, request.name, userId);
    return typeof made === "string" ? fail(made) : ok({ playlistId: made.id });
  }
  if (request.kind === "shuffleQueue" || request.kind === "clearQueue") {
    const kind = request.kind === "shuffleQueue" ? "shuffle" : "clear";
    const refused = refusal(session, { kind }, caller.actor);
    if (refused) return fail(refused);
    if (!applyControl(session, { kind }, by(caller))) {
      return fail(kind === "shuffle" ? "Not enough tracks in the queue to shuffle." : "The queue is already empty.");
    }
    return ok({ undoId: session.queueUndo!.id, count: kind === "clear" ? session.queueUndo!.before.length : session.queue.length });
  }
  if (request.kind === "undoQueue") {
    const refused = refusal(session, { kind: "undoQueue" }, caller.actor);
    if (refused) return fail(refused);
    return undoQueue(session, request.undoId, by(caller)) ? ok() : fail("Too late to undo that.");
  }
  if (request.kind === "playlistsWith") return ok({ playlistIds: playlistsWith(session.guildId, request.videoId) });
  if (request.kind === "lookup") return lookup(caller, userId, request.query);
  if (request.kind === "addCollection") return addCollection(caller, userId, request);
  if (request.kind === "enqueueVideo") {
    const { tracks, blocked } = await known(caller, [request.videoId]);
    if (tracks.length === 0) return fail(blocked > 0 ? BLOCKED : "Search again: that result has expired.");
    if (request.now && session.current) {
      const refused = refusal(session, { kind: "playNow" }, caller.actor);
      if (refused) return fail(refused);
      // Straight to it: queued at the front, then the current track is skipped,
      // reported as one "started" line.
      applyControl(session, { kind: "enqueue", tracks, next: true }, { ...by(caller), silent: true });
      const note: LastAction = { kind: "start", title: tracks[0]!.title, ...(caller.name ? { by: caller.name } : {}) };
      applyControl(session, { kind: "skip" }, { ...by(caller), note });
      return ok();
    }
    applyControl(session, { kind: "enqueue", tracks, next: request.next }, by(caller));
    return ok();
  }

  const playlist = own(caller, request.playlistId);
  if (!playlist) return fail("That playlist was deleted.");
  const from = { id: playlist.id, name: playlist.name };

  switch (request.kind) {
    case "renamePlaylist": {
      const error = renamePlaylist(playlist.id, request.name);
      return error ? fail(error) : ok();
    }
    case "deletePlaylist":
      deletePlaylist(playlist.id);
      emitAction(session, {
        kind: "playlistDelete",
        name: playlist.name,
        count: playlist.tracks.length,
        ...(caller.name ? { by: caller.name } : {}),
      });
      return ok();
    case "queuePlaylist": {
      const outcome = queuePlaylist(session, playlist, { ...by(caller), next: request.next, shuffle: request.shuffle });
      return typeof outcome === "string" ? fail(outcome) : ok();
    }
    case "queuePlaylistTrack": {
      if (playlist.tracks[request.index]?.videoId !== request.videoId) return fail("The playlist changed; try again.");
      const track = queueable(playlist)[request.index]!;
      applyControl(session, { kind: "enqueue", tracks: [track], next: request.next }, { ...by(caller), playlist: from });
      return ok();
    }
    case "movePlaylistTrack":
      return moveTrack(playlist.id, request.from, request.to, request.videoId)
        ? ok()
        : fail("The playlist changed; try again.");
    case "removePlaylistTrack":
      return removeTrack(playlist.id, request.index, request.videoId)
        ? ok()
        : fail("The playlist changed; try again.");
    case "restorePlaylistTrack":
      return restoreTrack(playlist.id, request.videoId) ? ok() : fail("Too late to put it back.");
    case "addToPlaylist": {
      const { tracks, blocked } = await known(caller, request.videoIds);
      if (tracks.length === 0) return fail(blocked > 0 ? BLOCKED : "Those videos aren't in the room anymore.");
      const added = addTracksTo(playlist.id, tracks, userId);
      if (typeof added === "string") return fail(added);
      const { added: count, duplicates, overflow } = added;
      return ok({ added: count, duplicates, overflow, name: added.playlist.name });
    }
  }
}
