// Signing in on the site with Discord (OAuth2 authorization code, `identify`
// only). The callback hands the site an account token (src/accountToken.ts) in
// the URL hash, which the site moves to localStorage at once; the server keeps
// nothing. A short-lived cookie holds the sign-in's nonce, so a sign-in
// someone else started can't finish in this browser.
import type { FastifyInstance, FastifyReply } from "fastify";
import { signAccountToken, signSignInState, STATE_TTL_MS, verifySignInState } from "../accountToken.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

const DISCORD = "https://discord.com";
const COOKIE = "piccolinoh_signin";
/** A room id (the only part of the site's address worth coming back to). */
const ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;

let clientId: string | undefined = config.DISCORD_CLIENT_ID;
let fetchImpl: typeof fetch = (...args) => fetch(...args);

/** The Discord application's id, once the bot knows it (unless DISCORD_CLIENT_ID set it). */
export function setOAuthClientId(id: string | undefined): void {
  clientId = config.DISCORD_CLIENT_ID ?? id;
}

/** Tests stand in for Discord. */
export function setAuthFetch(f: typeof fetch): void {
  fetchImpl = f;
}

export function signInEnabled(): boolean {
  return Boolean(config.DISCORD_CLIENT_SECRET && clientId);
}

function base(): string {
  return config.PUBLIC_BASE_URL.replace(/\/$/, "");
}

export function redirectUri(): string {
  return `${base()}/auth/discord/callback`;
}

/** Back to the site: the room it came from (if any) plus `extra` in the hash. */
function backTo(reply: FastifyReply, room: string, extra: string): FastifyReply {
  return reply.header("cache-control", "no-store").redirect(`${base()}/#${room}&${extra}`);
}

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

function cookie(value: string, maxAgeSec: number): string {
  const secure = config.PUBLIC_BASE_URL.startsWith("https:") ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

/** Trades the code for the person's Discord id and name; the access token is revoked right after. */
async function whoSignedIn(code: string): Promise<{ userId: string; name: string }> {
  const form = (fields: Record<string, string>) => new URLSearchParams({ client_id: clientId!, client_secret: config.DISCORD_CLIENT_SECRET!, ...fields });
  const tokenRes = await fetchImpl(`${DISCORD}/api/v10/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form({ grant_type: "authorization_code", code, redirect_uri: redirectUri() }),
  });
  if (!tokenRes.ok) throw new Error(`token exchange: ${tokenRes.status}`);
  const { access_token: accessToken } = (await tokenRes.json()) as { access_token?: unknown };
  if (typeof accessToken !== "string") throw new Error("token exchange: no access token");
  try {
    const meRes = await fetchImpl(`${DISCORD}/api/v10/users/@me`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!meRes.ok) throw new Error(`users/@me: ${meRes.status}`);
    const me = (await meRes.json()) as { id?: unknown; username?: unknown; global_name?: unknown };
    if (typeof me.id !== "string" || typeof me.username !== "string") throw new Error("users/@me: unexpected shape");
    return { userId: me.id, name: typeof me.global_name === "string" && me.global_name ? me.global_name : me.username };
  } finally {
    // Nothing else needs it; don't leave it valid for a week.
    void fetchImpl(`${DISCORD}/api/v10/oauth2/token/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form({ token: accessToken, token_type_hint: "access_token" }),
    }).catch(() => {});
  }
}

export function registerAuth(app: FastifyInstance): void {
  app.get("/api/signin", async (_req, reply) => reply.header("cache-control", "no-store").send({ enabled: signInEnabled() }));

  // `r` is the room the site was showing, to come back to.
  app.get<{ Querystring: { r?: string } }>("/auth/discord", async (req, reply) => {
    const room = ROOM_ID.test(req.query.r ?? "") ? req.query.r! : "";
    if (!signInEnabled()) return backTo(reply, room, "signin=off");
    const { state, nonce } = signSignInState(room);
    const url = new URL(`${DISCORD}/oauth2/authorize`);
    url.search = new URLSearchParams({
      client_id: clientId!,
      response_type: "code",
      redirect_uri: redirectUri(),
      scope: "identify",
      state,
      prompt: "none",
    }).toString();
    return reply
      .header("set-cookie", cookie(nonce, STATE_TTL_MS / 1000))
      .header("cache-control", "no-store")
      .redirect(url.toString());
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/auth/discord/callback", async (req, reply) => {
    reply.header("set-cookie", cookie("", 0));
    const nonce = readCookie(req.headers.cookie, COOKIE);
    const checked = req.query.state ? verifySignInState(req.query.state, nonce) : null;
    const room = checked?.back ?? "";
    if (!checked || !signInEnabled()) return backTo(reply, room, "signin=failed");
    if (req.query.error || !req.query.code) return backTo(reply, room, "signin=cancelled");
    try {
      const who = await whoSignedIn(req.query.code);
      logger.info({ userId: who.userId }, "sign-in: signed in on the site");
      return backTo(reply, room, `a=${signAccountToken(who)}`);
    } catch (err) {
      logger.warn({ err }, "sign-in: Discord didn't complete it");
      return backTo(reply, room, "signin=failed");
    }
  });
}
