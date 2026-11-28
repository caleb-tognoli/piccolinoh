// POST /api/rooms: the start page's list for someone signed in with Discord.
// Every room in the servers they share with the bot whose channel they can
// see, grouped by server, with what's playing and how many are watching. POST
// so the account token stays out of URLs and logs.
import { z } from "zod";
import { verifyAccountToken } from "../accountToken.js";
import { logger } from "../logger.js";
import { membership } from "./members.js";
import type { Session } from "./session.js";
import { allSessions } from "./store.js";

export const roomsRequestSchema = z.object({ account: z.string().min(1).max(2000) });

export interface RoomSummary {
  sessionId: string;
  channelName?: string;
  /** What's playing (or stopped partway, paused). */
  playing?: { title: string; author: string; paused: boolean };
  /** Browsers in the room now. */
  watching: number;
  queued: number;
}

export interface ServerRooms {
  guildName: string;
  rooms: RoomSummary[];
}

export interface RoomsResponse {
  /** Who the token names, so the site can say "Signed in as". */
  name: string;
  servers: ServerRooms[];
}

export type RoomsReply = { status: 200; body: RoomsResponse } | { status: 400 | 401; body: { error: string } };

function summary(session: Session): RoomSummary {
  const current = session.current;
  return {
    sessionId: session.id,
    ...(session.channelName ? { channelName: session.channelName } : {}),
    ...(current ? { playing: { title: current.title, author: current.author, paused: current.pausedAtPositionSec != null } } : {}),
    watching: session.clients.size,
    queued: session.queue.length,
  };
}

/** Rooms playing first, then rooms with people in them, then by channel name. */
function rank(a: RoomSummary, b: RoomSummary): number {
  const live = (r: RoomSummary) => (r.playing && !r.playing.paused ? 2 : 0) + (r.watching > 0 ? 1 : 0);
  return live(b) - live(a) || (a.channelName ?? "").localeCompare(b.channelName ?? "");
}

export async function roomsReply(body: unknown): Promise<RoomsReply> {
  const parsed = roomsRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: { error: "Bad request." } };
  const account = verifyAccountToken(parsed.data.account);
  if (!account) return { status: 401, body: { error: "Your sign-in has expired. Sign in again." } };

  const byGuild = new Map<string, Session[]>();
  for (const session of allSessions()) {
    // A room from before rooms per channel has no channel to check yet.
    if (!session.channelId) continue;
    byGuild.set(session.guildId, [...(byGuild.get(session.guildId) ?? []), session]);
  }
  const servers = await Promise.all(
    [...byGuild].map(async ([guildId, sessions]): Promise<ServerRooms | null> => {
      try {
        const member = await membership(guildId, account.userId);
        if (!member) return null;
        const seen = await Promise.all(sessions.map((s) => member.canView(s.channelId!)));
        const rooms = sessions.filter((_, i) => seen[i]).map(summary).sort(rank);
        return rooms.length > 0 ? { guildName: member.guildName, rooms } : null;
      } catch (err) {
        logger.warn({ err, guildId }, "rooms: couldn't check a server");
        return null;
      }
    }),
  );
  return {
    status: 200,
    body: {
      name: account.name,
      servers: servers.filter((s): s is ServerRooms => s !== null).sort((a, b) => a.guildName.localeCompare(b.guildName)),
    },
  };
}
