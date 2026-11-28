// POST /api/wrapped: a Wrapped page's data. The body carries the page's signed
// link and, optionally, the join tokens this browser keeps (never in a URL):
// one from the same server adds that person's own cards.
import { z } from "zod";
import { verifyJoinTokenForGuild } from "../joinToken.js";
import { logger } from "../logger.js";
import { verifyWrappedLink } from "../wrappedLink.js";
import { periodFromKey } from "./calendar.js";
import { zoneFor } from "./settings.js";
import {
  type SiteWrapped,
  type SiteWrappedYou,
  wrapped,
  wrappedForBrowser,
  wrappedOpen,
  wrappedYou,
  youForBrowser,
} from "./wrapped.js";

export const wrappedRequestSchema = z.object({
  t: z.string().min(1).max(2000),
  me: z.array(z.string().min(1).max(2000)).max(20).optional(),
});

export interface WrappedResponse {
  wrapped: SiteWrapped;
  /** The zone its days and hours are in, for showing dates. */
  timeZone: string;
  guildName?: string;
  /** Set when the Wrapped is one channel's. */
  channelName?: string;
  you?: SiteWrappedYou & { name: string };
}

export type WrappedReply = { status: 200; body: WrappedResponse } | { status: 400 | 403 | 503; body: { error: string } };

export async function wrappedReply(body: unknown, nowMs = Date.now()): Promise<WrappedReply> {
  const parsed = wrappedRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: { error: "Bad request." } };
  const link = verifyWrappedLink(parsed.data.t, nowMs);
  const zone = link && (link.timeZone ?? zoneFor(link.guildId));
  const period = link && zone && periodFromKey(link.period, zone);
  if (!link || !zone || !period) {
    return { status: 403, body: { error: "This Wrapped link is invalid or has expired. Run /wrapped in Discord for a new one." } };
  }
  if (!wrappedOpen()) return { status: 503, body: { error: "Wrapped isn't available right now." } };

  const scope = { guildId: link.guildId, ...(link.roomId ? { roomId: link.roomId } : {}) };
  try {
    const site = await wrappedForBrowser(link.guildId, wrapped(scope, period, zone, nowMs));
    const who = (parsed.data.me ?? []).map((t) => verifyJoinTokenForGuild(t, link.guildId)).find((id) => id !== null);
    return {
      status: 200,
      body: {
        wrapped: site,
        timeZone: zone,
        ...(link.guildName ? { guildName: link.guildName } : {}),
        ...(link.channelName ? { channelName: link.channelName } : {}),
        ...(who ? { you: { name: who.name, ...youForBrowser(wrappedYou(scope, period, who.userId)) } } : {}),
      },
    };
  } catch (err) {
    logger.error({ err }, "wrapped: failed to build");
    return { status: 503, body: { error: "Wrapped isn't available right now." } };
  }
}
