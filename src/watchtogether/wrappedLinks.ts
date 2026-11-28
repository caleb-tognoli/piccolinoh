// Wrapped links for a room on the site: the Stats panel's Wrapped menu and
// /wrapped in the command box. Only the server can sign them (wrappedLink.ts),
// so the site asks for them; anyone in the room may, like the server stats.
import { signWrappedLink, wrappedUrl } from "../wrappedLink.js";
import { type CalendarPeriod, periodContaining, periodFromKey } from "./calendar.js";
import type { Session } from "./session.js";
import { zoneFor } from "./settings.js";
import { wrappedOpen, wrappedPeriods, type WrappedScope } from "./wrapped.js";

/** A guild's name; the bot provides it. Undefined when it isn't known. */
export type GuildNameSource = (guildId: string) => string | undefined;

let guildNameSource: GuildNameSource = () => undefined;

export function setGuildNameSource(fn: GuildNameSource): void {
  guildNameSource = fn;
}

/** A period a Wrapped menu offers, with its story's address. */
export interface SiteWrappedLink {
  key: string;
  /** "November 2026 (so far)", "Q4 2026", "2026". */
  label: string;
  url: string;
}

export const WRAPPED_UNAVAILABLE = "Wrapped isn't available right now.";

/** The room's plays, or (`server`) its whole server's. */
export function roomScope(session: Session, server: boolean): WrappedScope {
  return server ? { guildId: session.guildId } : { guildId: session.guildId, roomId: session.id };
}

/** "November 2026", or "November 2026 (so far)" while it isn't over. */
export function periodLabel(period: CalendarPeriod, nowMs = Date.now()): string {
  return nowMs < period.end ? `${period.label} (so far)` : period.label;
}

/** The periods with plays in the room's (or server's) scope, newest first. */
export function roomPeriods(session: Session, server: boolean, nowMs = Date.now()): CalendarPeriod[] {
  return wrappedOpen() ? wrappedPeriods(roomScope(session, server), zoneFor(session.guildId), nowMs) : [];
}

/** The signed story address for one period. */
export function roomWrappedUrl(session: Session, server: boolean, period: CalendarPeriod, nowMs = Date.now()): string {
  const guildName = guildNameSource(session.guildId);
  const token = signWrappedLink(
    {
      guildId: session.guildId,
      ...(server ? {} : { roomId: session.id }),
      period: period.key,
      ...(guildName ? { guildName } : {}),
      ...(!server && session.channelName ? { channelName: session.channelName } : {}),
      timeZone: zoneFor(session.guildId),
    },
    nowMs,
  );
  return wrappedUrl(token);
}

/** Every period with plays, each with its story's address: the Stats panel's Wrapped menu. */
export function roomWrappedLinks(session: Session, server: boolean, nowMs = Date.now()): SiteWrappedLink[] {
  return roomPeriods(session, server, nowMs).map((period) => ({
    key: period.key,
    label: periodLabel(period, nowMs),
    url: roomWrappedUrl(session, server, period, nowMs),
  }));
}

/**
 * One period's story, for /wrapped on the site: `periodKey` ("2026-11") or
 * this month. An error message when it has no plays or isn't a period.
 */
export function roomWrapped(
  session: Session,
  server: boolean,
  periodKey: string | undefined,
  nowMs = Date.now(),
): { label: string; url: string } | string {
  if (!wrappedOpen()) return WRAPPED_UNAVAILABLE;
  const zone = zoneFor(session.guildId);
  const period = periodKey ? periodFromKey(periodKey, zone) : periodContaining("month", nowMs, zone);
  if (!period) return "Pick a period from the list.";
  const where = server ? "this server" : session.channelName ? `#${session.channelName}` : "this channel";
  if (!roomPeriods(session, server, nowMs).some((p) => p.key === period.key)) {
    return `Nothing was played in ${where} in ${period.label}.`;
  }
  return { label: periodLabel(period, nowMs), url: roomWrappedUrl(session, server, period, nowMs) };
}
