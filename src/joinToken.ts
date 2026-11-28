// Signed tokens embedded in /join links. They carry the user's Discord display
// name, user id and server name to the web client; the server checks the
// signature before trusting them.
import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";

/** A /join link: short, since links get copied around. */
export const LINK_TTL_MS = 60 * 60 * 1000;
/** What a joined browser keeps (in localStorage, never in the URL), so it rejoins named for a month. */
export const BROWSER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface Payload {
  sid: string;
  gid: string;
  dn: string;
  /** Discord user id. Links handed out before it existed have none. */
  uid?: string;
  /** Discord server name, for the start page's room list. Older tokens have none. */
  gn?: string;
  exp: number;
}

function sign(payloadB64: string): Buffer {
  return createHmac("sha256", config.JOIN_TOKEN_SECRET).update(payloadB64).digest();
}

export function signJoinToken(input: Omit<Payload, "exp"> & { exp?: number }): string {
  const payload: Payload = { ...input, exp: input.exp ?? Date.now() + LINK_TTL_MS };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${payloadB64}.${sign(payloadB64).toString("base64url")}`;
}

export interface JoinIdentity {
  name: string;
  userId?: string;
  guildName?: string;
}

/** An authentic, unexpired token's payload. */
function readJoinToken(token: string): Payload | null {
  const [payloadB64, sigB64, ...rest] = token.split(".");
  if (!payloadB64 || !sigB64 || rest.length > 0) return null;

  const expectedSig = sign(payloadB64);
  const providedSig = Buffer.from(sigB64, "base64url");
  if (expectedSig.length !== providedSig.length || !timingSafeEqual(expectedSig, providedSig)) {
    return null;
  }

  let payload: Payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Payload;
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
  if (typeof payload.dn !== "string") return null;
  return payload;
}

function identity(payload: Payload): JoinIdentity {
  return {
    name: payload.dn,
    ...(typeof payload.uid === "string" ? { userId: payload.uid } : {}),
    ...(typeof payload.gn === "string" ? { guildName: payload.gn } : {}),
  };
}

/** Returns who the token names if it is authentic, unexpired and for this session. */
export function verifyJoinToken(token: string, expected: { sid: string; gid: string }): JoinIdentity | null {
  const payload = readJoinToken(token);
  if (!payload || payload.sid !== expected.sid || payload.gid !== expected.gid) return null;
  return identity(payload);
}

/** Who a token names, if it is authentic, unexpired, from any room of this server, and carries a user id. */
export function verifyJoinTokenForGuild(token: string, gid: string): (JoinIdentity & { userId: string }) | null {
  const payload = readJoinToken(token);
  if (!payload || payload.gid !== gid || typeof payload.uid !== "string") return null;
  return { ...identity(payload), userId: payload.uid };
}
