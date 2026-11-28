// Who may do what in a room. With no DJ role set, anyone in the room may do
// anything browsers can; guests (no Discord identity) only when the server lets
// them control. With a DJ role, the disruptive actions (skip, seek, clear,
// shuffle, replays, autoplay, and removing or moving other people's tracks) are
// for DJs: members with the role, or with Manage Server. Adding, pausing and
// resuming, skipping past a sponsor read, and handling your own tracks stay
// open. The room's own actions (auto-skips, idle pauses) carry no actor and are
// never refused.
import type { ControlAction } from "./control.js";
import { membership } from "./members.js";
import type { Session, Track } from "./session.js";
import { getSettings } from "./settings.js";

/** Whoever is acting, for the DJ rules. */
export interface Actor {
  /** Their Discord id; absent for a guest on the site. */
  userId?: string;
  /** Has the server's DJ role, or Manage Server. */
  dj: boolean;
  /** Has Manage Server, so may change the server's settings. */
  admin: boolean;
}

export const GUEST: Actor = Object.freeze({ dj: false, admin: false });

/** Everything the rules cover: the controls, plus a few changes that don't go through applyControl. */
export type Gated = ControlAction | { kind: "autoplay" } | { kind: "undoQueue" } | { kind: "playNow" };

/** What a browser may do, as the site is told it, so it can hide the rest. */
export interface Rights {
  /** May use the controls at all (false for guests in a view-only server). */
  control: boolean;
  /** May do everything, other people's tracks included. */
  dj: boolean;
  /** May change the server's settings. */
  admin: boolean;
}

/** Whether `actor` may do everything in `guildId` (no DJ role set, or they're a DJ). */
export function unrestricted(guildId: string, actor: Actor): boolean {
  return !getSettings(guildId).djRoleId || actor.dj;
}

export function rightsOf(guildId: string, actor: Actor): Rights {
  const control = Boolean(actor.userId) || getSettings(guildId).guests === "control";
  return { control, dj: control && unrestricted(guildId, actor), admin: actor.admin };
}

const djOnly = (what: string) => `Only DJs can ${what} here.`;

/** Why `actor` may not do `action` in `session` right now, or undefined when they may. */
export function refusal(session: Session, action: Gated, actor: Actor | undefined): string | undefined {
  if (!actor) return undefined;
  const settings = getSettings(session.guildId);
  if (!actor.userId && settings.guests === "view") return "Guests can only watch in this room.";
  if (!settings.djRoleId || actor.dj) return undefined;
  const mine = (track: Track | undefined) => !track || (Boolean(actor.userId) && track.addedBy?.userId === actor.userId);
  switch (action.kind) {
    case "play":
    case "pause":
    case "skipSegment":
    case "enqueue":
      return undefined;
    case "skip":
    case "playNow":
      return mine(session.current) ? undefined : djOnly("skip other people's tracks");
    case "seek":
      return djOnly("seek");
    case "remove":
      return mine(session.queue[action.index]) ? undefined : djOnly("remove other people's tracks");
    case "restore": {
      const removed = session.recentlyRemoved.filter((r) => r.track.videoId === action.videoId).at(-1);
      return mine(removed?.track) ? undefined : djOnly("put back other people's tracks");
    }
    case "reorder":
      return mine(session.queue[action.from]) ? undefined : djOnly("move other people's tracks");
    case "clear":
      return djOnly("clear the queue");
    case "shuffle":
      return djOnly("shuffle the queue");
    case "undoQueue":
      return djOnly("undo that");
    case "relive":
    case "unrelive":
      return djOnly("replay past sessions");
    case "autoplay":
      return djOnly("turn autoplay on or off");
  }
}

/**
 * A site browser as an actor: a guest without `userId`; otherwise whether
 * they're a DJ and an admin, from the bot's (cached) look at their roles.
 * Someone the bot can't look up counts as neither.
 */
export async function siteActor(guildId: string, userId: string | undefined): Promise<Actor> {
  if (!userId) return GUEST;
  const member = await membership(guildId, userId).catch(() => null);
  if (!member) return { userId, dj: false, admin: false };
  const role = getSettings(guildId).djRoleId;
  return { userId, dj: member.admin || (role !== undefined && member.roleIds.includes(role)), admin: member.admin };
}
