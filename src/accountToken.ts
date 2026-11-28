// Signed tokens for people who signed in on the site with Discord. An account
// token names a Discord user for a month, in any room of any server they can
// see; the site keeps it in localStorage and sends it in the WebSocket hello
// and in POST bodies, never in a URL. Signed in their own domain, so a join
// token can never pass for one, nor the reverse.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";

/** How long a sign-in lasts. */
export const ACCOUNT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** How long the Discord sign-in page may take. */
export const STATE_TTL_MS = 10 * 60 * 1000;

export interface Account {
  userId: string;
  /** Their Discord name (global display name, else username); rooms show their server nickname instead. */
  name: string;
}

function sign(domain: string, payloadB64: string): Buffer {
  return createHmac("sha256", config.JOIN_TOKEN_SECRET).update(`${domain}:${payloadB64}`).digest();
}

function seal(domain: string, payload: object): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${payloadB64}.${sign(domain, payloadB64).toString("base64url")}`;
}

/** The payload of an authentic token of this domain, or null. Expiry is the caller's. */
function open(domain: string, token: string): Record<string, unknown> | null {
  const [payloadB64, sigB64, ...rest] = token.split(".");
  if (!payloadB64 || !sigB64 || rest.length > 0) return null;
  const expected = sign(domain, payloadB64);
  const provided = Buffer.from(sigB64, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  try {
    const payload: unknown = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function signAccountToken(account: Account, exp = Date.now() + ACCOUNT_TTL_MS): string {
  return seal("account", { uid: account.userId, dn: account.name, exp });
}

/** Who an authentic, unexpired account token names. */
export function verifyAccountToken(token: string, nowMs = Date.now()): Account | null {
  const p = open("account", token);
  if (!p || typeof p["uid"] !== "string" || typeof p["dn"] !== "string" || typeof p["exp"] !== "number") return null;
  if (p["exp"] < nowMs) return null;
  return { userId: p["uid"], name: p["dn"] };
}

/**
 * The OAuth `state` for one sign-in: a fresh nonce (also kept in a cookie, so
 * a sign-in someone else started can't finish in this browser) and where to
 * go back to on the site.
 */
export function signSignInState(back: string, nowMs = Date.now()): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString("base64url");
  return { state: seal("signin", { n: nonce, r: back, exp: nowMs + STATE_TTL_MS }), nonce };
}

export function verifySignInState(state: string, nonce: string | undefined, nowMs = Date.now()): { back: string } | null {
  const p = open("signin", state);
  if (!p || typeof p["n"] !== "string" || typeof p["r"] !== "string" || typeof p["exp"] !== "number") return null;
  if (p["exp"] < nowMs || !nonce || p["n"] !== nonce) return null;
  return { back: p["r"] };
}
