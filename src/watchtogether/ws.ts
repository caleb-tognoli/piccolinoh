import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { type Account, verifyAccountToken } from "../accountToken.js";
import { BROWSER_TTL_MS, type JoinIdentity, signJoinToken, verifyJoinToken } from "../joinToken.js";
import { logger } from "../logger.js";
import { ensureChapters } from "./chapters.js";
import { applyControl, handlePlaybackError, learnLength, setAutoplay } from "./control.js";
import { browserJoined, watchIdle } from "./idle.js";
import { handlePlaylistRequest, playlistDetail, playlistSummaries, type Reply } from "./playlistApi.js";
import { getPlaylist, onPlaylistChange, playlistsOpen } from "./playlists.js";
import type { LookupEntry } from "./lookups.js";
import { membership } from "./members.js";
import { recordListener, setViewerSource } from "./plays.js";
import { ensureSegments } from "./segments.js";
import { clientMessageSchema } from "./protocol.js";
import { onSessionChange, serializeForClient, type Session } from "./session.js";
import { getSession, sessionsForGuild } from "./store.js";

const HELLO_TIMEOUT_MS = 5_000;
/** Keeps a connected browser's month-long token rolling. */
export const TOKEN_REFRESH_MS = 20 * 60_000;

function freshToken(session: Session, who: JoinIdentity): () => string {
  const uid = who.userId ? { uid: who.userId } : {};
  const gn = who.guildName ? { gn: who.guildName } : {};
  return () => signJoinToken({ sid: session.id, gid: session.guildId, dn: who.name, ...uid, ...gn, exp: Date.now() + BROWSER_TTL_MS });
}

interface Client {
  id: string;
  displayName?: string;
  /** Discord user id, from a join link that carried one. Never sent to browsers. */
  userId?: string;
  /** The playlist whose tracks this browser is sent as they change. */
  following?: number;
  /** Videos it looked up lately, so it can queue or save them by id. */
  lookups: Map<string, LookupEntry>;
}

const clients = new WeakMap<WebSocket, Client>();

setViewerSource((session) => [...session.clients].flatMap((ws) => clients.get(ws)?.userId ?? []));

function send(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function broadcast(session: Session, payload: unknown): void {
  for (const ws of session.clients) send(ws, payload);
}

function stateMessage(session: Session) {
  return { type: "state", session: serializeForClient(session), serverMs: Date.now() };
}

function broadcastPresence(session: Session): void {
  const members = [...session.clients].map((ws) => {
    const { id, displayName } = clients.get(ws)!;
    return displayName ? { id, displayName } : { id };
  });
  broadcast(session, { type: "presence", members });
}

onSessionChange((session) => broadcast(session, stateMessage(session)));

function playlistsMessage(session: Session) {
  return { type: "playlists", playlists: playlistsOpen() ? playlistSummaries(session.guildId) : [] };
}

// Playlists belong to the guild: every browser in each of its rooms gets the
// list; those viewing a playlist get its tracks.
onPlaylistChange((guildId, playlistId, gone) => {
  const sessions = sessionsForGuild(guildId);
  for (const session of sessions) broadcast(session, playlistsMessage(session));
  const watchers = sessions.flatMap((s) => [...s.clients]).filter((ws) => clients.get(ws)?.following === playlistId);
  if (watchers.length === 0) return;
  const playlist = gone ? undefined : getPlaylist(playlistId);
  const payload = playlist ? { type: "playlist", playlist: playlistDetail(playlist) } : { type: "playlistGone", playlistId };
  for (const ws of watchers) {
    if (!playlist) delete clients.get(ws)!.following;
    send(ws, payload);
  }
});

/** Who a signed-in person is in this room: their nickname there, if they're in its server and can see its channel. */
async function signedIn(session: Session, account: Account): Promise<JoinIdentity | null> {
  const member = await membership(session.guildId, account.userId);
  if (!member) return null;
  if (session.channelId && !(await member.canView(session.channelId))) return null;
  return { name: member.name, userId: account.userId, guildName: member.guildName };
}

export function attachSocket(ws: WebSocket): void {
  let session: Session | undefined;
  let refreshTimer: NodeJS.Timeout | undefined;
  /** Messages that came in while a sign-in was being checked; handled, in order, once it is. */
  let held: Buffer[] | undefined;
  const helloTimer = setTimeout(() => ws.close(1008, "no hello"), HELLO_TIMEOUT_MS);

  function welcome(room: Session, who: JoinIdentity | null): void {
    session = room;
    const id = randomUUID();
    clients.set(ws, {
      id,
      ...(who ? { displayName: who.name } : {}),
      ...(who?.userId ? { userId: who.userId } : {}),
      lookups: new Map(),
    });
    room.clients.add(ws);
    if (who?.userId) recordListener(room, who.userId);
    // Lets the browser find itself in presence lists. A named browser also
    // gets a month-long token now and every so often, kept out of the URL,
    // so it rejoins named long after the link's hour is up.
    const fresh = who ? freshToken(room, who) : undefined;
    // canEdit: playlists (and adding tracks) need a Discord id.
    send(ws, { type: "welcome", clientId: id, canEdit: Boolean(who?.userId), ...(fresh ? { joinToken: fresh() } : {}) });
    if (fresh) refreshTimer = setInterval(() => send(ws, { type: "joinToken", joinToken: fresh() }), TOKEN_REFRESH_MS);
    // A room restored after a restart has no chapters or segments yet; known ones go in this state.
    ensureChapters(room);
    ensureSegments(room);
    send(ws, stateMessage(room));
    send(ws, playlistsMessage(room));
    broadcastPresence(room);
    browserJoined(room);
  }

  ws.on("message", (raw: Buffer) => {
    if (held) held.push(raw);
    else handle(raw);
  });

  function handle(raw: Buffer): void {
    let json: unknown;
    try {
      json = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    const parsed = clientMessageSchema.safeParse(json);
    if (!parsed.success) return;
    const msg = parsed.data;

    if (msg.type === "hello") {
      if (session) return;
      clearTimeout(helloTimer);
      const room = getSession(msg.sessionId);
      if (!room) {
        ws.close(1008, "invalid session");
        return;
      }
      const joined = msg.joinToken ? verifyJoinToken(msg.joinToken, { sid: room.id, gid: room.guildId }) : null;
      const account = !joined && msg.accountToken ? verifyAccountToken(msg.accountToken) : null;
      if (!account) {
        welcome(room, joined);
        return;
      }
      // Signed in with Discord: ask the bot who they are in this server.
      held = [];
      void signedIn(room, account)
        .catch((err: unknown) => {
          logger.warn({ err, roomId: room.id }, "sign-in: couldn't check a member");
          return null;
        })
        .then((who) => {
          const queued = held ?? [];
          held = undefined;
          if (ws.readyState !== WebSocket.OPEN) return;
          if (getSession(room.id) !== room) {
            ws.close(1008, "invalid session");
            return;
          }
          welcome(room, who);
          for (const m of queued) handle(m);
        });
      return;
    }

    if (!session) return;
    switch (msg.type) {
      case "ping":
        send(ws, { type: "pong", t0: msg.t0, serverMs: Date.now() });
        return;
      case "control": {
        const { displayName, userId } = clients.get(ws)!;
        const by = { ...(displayName ? { by: displayName } : {}), ...(userId ? { userId } : {}) };
        if (msg.action.kind === "autoplayOn") setAutoplay(session, true, by);
        else applyControl(session, msg.action, by);
        return;
      }
      case "request": {
        const client = clients.get(ws)!;
        const caller = {
          session,
          ...(client.displayName ? { name: client.displayName } : {}),
          ...(client.userId ? { userId: client.userId } : {}),
          lookups: client.lookups,
        };
        const follow = (playlistId: number | null) => {
          if (playlistId === null) delete client.following;
          else client.following = playlistId;
        };
        void handlePlaylistRequest(caller, msg.request, follow)
          .catch((err: unknown): Reply => {
            logger.error({ err, request: msg.request.kind }, "site request failed");
            return { ok: false, error: "Something went wrong." };
          })
          .then((reply) => send(ws, { type: "reply", id: msg.id, ...reply }));
        return;
      }
      case "playbackError":
        handlePlaybackError(session, clients.get(ws)!.id, msg.videoId, msg.code);
        return;
      case "length":
        learnLength(session, msg.videoId, msg.durationSec);
        return;
    }
  }

  ws.on("close", () => {
    clearTimeout(helloTimer);
    clearInterval(refreshTimer);
    if (!session) return;
    session.clients.delete(ws);
    broadcastPresence(session);
    watchIdle(session);
  });
}
