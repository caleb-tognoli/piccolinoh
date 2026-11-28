// Signed links to a Wrapped page, handed out by /wrapped. They name a server,
// optionally one room, and a period; whoever has one sees that Wrapped, so it
// can be passed around the server. Signed with the join secret, under their
// own prefix so a join token can never pass for one (or the other way round).
import { createHmac, timingSafeEqual } from "node:crypto";
import { config, isTimeZone } from "./config.js";

/** Long enough to come back to a recap, short enough that old links die. */
export const WRAPPED_LINK_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface WrappedLink {
  guildId: string;
  /** Only this room's plays; the whole server without it. */
  roomId?: string;
  /** A period key: "2026-11", "2026-Q4" or "2026". */
  period: string;
  guildName?: string;
  channelName?: string;
  /** The zone its months start in, so a shared recap doesn't move when the server's zone changes. Older links have none. */
  timeZone?: string;
}

interface Payload {
  gid: string;
  rid?: string;
  p: string;
  gn?: string;
  cn?: string;
  z?: string;
  exp: number;
}

function sign(payloadB64: string): Buffer {
  return createHmac("sha256", config.JOIN_TOKEN_SECRET).update(`wrapped:${payloadB64}`).digest();
}

export function signWrappedLink(link: WrappedLink, nowMs = Date.now()): string {
  const payload: Payload = {
    gid: link.guildId,
    ...(link.roomId ? { rid: link.roomId } : {}),
    p: link.period,
    ...(link.guildName ? { gn: link.guildName } : {}),
    ...(link.channelName ? { cn: link.channelName } : {}),
    ...(link.timeZone ? { z: link.timeZone } : {}),
    exp: nowMs + WRAPPED_LINK_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${payloadB64}.${sign(payloadB64).toString("base64url")}`;
}

/** What a link names, if it is authentic and unexpired. */
export function verifyWrappedLink(token: string, nowMs = Date.now()): WrappedLink | null {
  const [payloadB64, sigB64, ...rest] = token.split(".");
  if (!payloadB64 || !sigB64 || rest.length > 0) return null;
  const expected = sign(payloadB64);
  const provided = Buffer.from(sigB64, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  let payload: Payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Payload;
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp < nowMs) return null;
  if (typeof payload.gid !== "string" || typeof payload.p !== "string") return null;
  return {
    guildId: payload.gid,
    ...(typeof payload.rid === "string" ? { roomId: payload.rid } : {}),
    period: payload.p,
    ...(typeof payload.gn === "string" ? { guildName: payload.gn } : {}),
    ...(typeof payload.cn === "string" ? { channelName: payload.cn } : {}),
    ...(typeof payload.z === "string" && isTimeZone(payload.z) ? { timeZone: payload.z } : {}),
  };
}

/** The site's address for a link. */
export function wrappedUrl(token: string): string {
  return `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/#wrapped/${token}`;
}
