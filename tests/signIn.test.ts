import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { ACCOUNT_TTL_MS, signAccountToken, signSignInState, verifyAccountToken, verifySignInState } from "../src/accountToken.js";
import { config } from "../src/config.js";
import { signJoinToken, verifyJoinToken } from "../src/joinToken.js";
import { applyControl } from "../src/watchtogether/control.js";
import { setAuthFetch, setOAuthClientId } from "../src/watchtogether/auth.js";
import { type Membership, setMemberService } from "../src/watchtogether/members.js";
import { roomsReply } from "../src/watchtogether/roomsApi.js";
import { startServer } from "../src/watchtogether/server.js";
import type { Session } from "../src/watchtogether/session.js";
import { getOrCreateRoom, resetStore } from "../src/watchtogether/store.js";
import { track } from "./helpers.js";

const ana = { userId: "111", name: "Ana" };
const site = config.PUBLIC_BASE_URL.replace(/\/$/, "");

/** Ana is in g1 (sees ch1 and ch2, not secret) and g2 (sees ch3); nobody else is anywhere. */
function fakeMembers(delayMs = 0): void {
  const servers: Record<string, { guildName: string; nick: string; sees: string[] }> = {
    g1: { guildName: "Night Owls", nick: "Ana (owls)", sees: ["ch1", "ch2"] },
    g2: { guildName: "Book Club", nick: "Ana", sees: ["ch3"] },
  };
  setMemberService({
    async member(guildId, userId): Promise<Membership | null> {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const s = servers[guildId];
      if (!s || userId !== ana.userId) return null;
      return { name: s.nick, guildName: s.guildName, roleIds: [], admin: false, canView: async (ch) => s.sees.includes(ch) };
    },
  });
}

beforeEach(() => {
  resetStore();
  fakeMembers();
});

afterEach(() => {
  setMemberService(undefined);
  resetStore();
});

describe("account tokens", () => {
  it("round-trips and expires", () => {
    expect(verifyAccountToken(signAccountToken(ana))).toEqual(ana);
    expect(verifyAccountToken(signAccountToken(ana, Date.now() - 1))).toBeNull();
    expect(verifyAccountToken(signAccountToken(ana), Date.now() + ACCOUNT_TTL_MS + 1000)).toBeNull();
  });

  it("never passes for a join token, nor the reverse", () => {
    const join = signJoinToken({ sid: "s", gid: "g", dn: "Ana", uid: "111", exp: Date.now() + 60_000 });
    expect(verifyAccountToken(join)).toBeNull();
    expect(verifyJoinToken(signAccountToken(ana), { sid: "s", gid: "g" })).toBeNull();
  });

  it("rejects a tampered token", () => {
    const [payload, sig] = signAccountToken(ana).split(".");
    const forged = Buffer.from(JSON.stringify({ uid: "999", dn: "Eve", exp: Date.now() + 60_000 })).toString("base64url");
    expect(verifyAccountToken(`${forged}.${sig}`)).toBeNull();
    expect(verifyAccountToken(`${payload}.${sig}x`)).toBeNull();
  });

  it("ties a sign-in state to its nonce", () => {
    const { state, nonce } = signSignInState("room1");
    expect(verifySignInState(state, nonce)).toEqual({ back: "room1" });
    expect(verifySignInState(state, "other")).toBeNull();
    expect(verifySignInState(state, undefined)).toBeNull();
    expect(verifySignInState(state, nonce, Date.now() + 11 * 60_000)).toBeNull();
  });
});

describe("POST /api/rooms", () => {
  it("lists the rooms someone can see, by server, playing first", async () => {
    const quiet = getOrCreateRoom("g1", "ch1", "lounge");
    const busy = getOrCreateRoom("g1", "ch2", "music");
    getOrCreateRoom("g1", "secret", "mods");
    const book = getOrCreateRoom("g2", "ch3", "reading");
    getOrCreateRoom("g3", "ch4", "elsewhere");
    busy.clients.add({ close() {} } as unknown as WebSocket);
    applyControl(busy, { kind: "enqueue", tracks: [track("a"), track("b")] });

    const reply = await roomsReply({ account: signAccountToken(ana) });
    expect(reply.status).toBe(200);
    if (reply.status !== 200) return;
    expect(reply.body.name).toBe("Ana");
    expect(reply.body.servers.map((s) => s.guildName)).toEqual(["Book Club", "Night Owls"]);
    const owls = reply.body.servers[1]!.rooms;
    expect(owls.map((r) => r.sessionId)).toEqual([busy.id, quiet.id]);
    expect(owls[0]).toMatchObject({ channelName: "music", playing: { title: "title a", paused: false }, watching: 1, queued: 1 });
    expect(owls[1]).toEqual({ sessionId: quiet.id, channelName: "lounge", watching: 0, queued: 0 });
    expect(reply.body.servers[0]!.rooms.map((r) => r.sessionId)).toEqual([book.id]);
  });

  it("turns down a bad or expired token", async () => {
    expect((await roomsReply({})).status).toBe(400);
    expect((await roomsReply({ account: "nope" })).status).toBe(401);
    expect((await roomsReply({ account: signAccountToken(ana, Date.now() - 1) })).status).toBe(401);
  });
});

describe("signing in over HTTP and the WebSocket", () => {
  let app: FastifyInstance;
  let port: number;
  let room: Session;

  beforeEach(async () => {
    room = getOrCreateRoom("g1", "ch1", "lounge");
    setOAuthClientId("333333333333333333");
    app = await startServer(0);
    port = (app.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    setOAuthClientId(undefined);
    setAuthFetch((...args) => fetch(...args));
    await app.close();
  });

  const url = (path: string) => `http://127.0.0.1:${port}${path}`;

  it("says whether sign-in is on", async () => {
    expect(await (await fetch(url("/api/signin"))).json()).toEqual({ enabled: true });
  });

  async function startSignIn(r = room.id): Promise<{ state: string; cookie: string }> {
    const res = await fetch(url(`/auth/discord?r=${encodeURIComponent(r)}`), { redirect: "manual" });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(to.searchParams.get("scope")).toBe("identify");
    expect(to.searchParams.get("redirect_uri")).toBe(`${site}/auth/discord/callback`);
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    return { state: to.searchParams.get("state")!, cookie };
  }

  function discordSays(user: object | null): string[] {
    const calls: string[] = [];
    setAuthFetch(async (input) => {
      const u = String(input);
      calls.push(u);
      if (u.endsWith("/oauth2/token")) return user ? Response.json({ access_token: "at" }) : new Response("", { status: 400 });
      if (u.endsWith("/users/@me")) return Response.json(user);
      return new Response("");
    });
    return calls;
  }

  const callback = (query: string, cookie?: string) =>
    fetch(url(`/auth/discord/callback?${query}`), { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });

  it("signs in through Discord and comes back to the room with an account token", async () => {
    const calls = discordSays({ id: "111", username: "ana_", global_name: "Ana" });
    const { state, cookie } = await startSignIn();
    const res = await callback(`code=c&state=${encodeURIComponent(state)}`, cookie);
    const to = res.headers.get("location")!;
    expect(to.startsWith(`${site}/#${room.id}&a=`)).toBe(true);
    expect(verifyAccountToken(to.split("&a=")[1]!)).toEqual(ana);
    expect(calls.some((c) => c.endsWith("/oauth2/token/revoke"))).toBe(true);
  });

  it("refuses a callback without this browser's sign-in cookie", async () => {
    discordSays({ id: "111", username: "ana_" });
    const { state } = await startSignIn();
    const res = await callback(`code=c&state=${encodeURIComponent(state)}`);
    expect(res.headers.get("location")).toBe(`${site}/#&signin=failed`);
  });

  it("reports a failed exchange and a cancelled sign-in", async () => {
    discordSays(null);
    let { state, cookie } = await startSignIn();
    let res = await callback(`code=c&state=${encodeURIComponent(state)}`, cookie);
    expect(res.headers.get("location")).toBe(`${site}/#${room.id}&signin=failed`);
    ({ state, cookie } = await startSignIn());
    res = await callback(`error=access_denied&state=${encodeURIComponent(state)}`, cookie);
    expect(res.headers.get("location")).toBe(`${site}/#${room.id}&signin=cancelled`);
  });

  it("keeps only a room id to come back to", async () => {
    for (const r of ["x&a=evil", "https://evil.example"]) {
      const { state, cookie } = await startSignIn(r);
      expect(verifySignInState(state, cookie.split("=")[1])).toEqual({ back: "" });
    }
  });

  function hello(sessionId: string, extra: object): { ws: WebSocket; welcome: Promise<any>; messages: any[] } {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: any[] = [];
    const welcome = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no welcome")), 3_000);
      ws.on("message", (raw: Buffer) => {
        const msg = JSON.parse(raw.toString("utf8"));
        messages.push(msg);
        if (msg.type !== "welcome") return;
        clearTimeout(timer);
        resolve(msg);
      });
    });
    ws.once("open", () => {
      ws.send(JSON.stringify({ type: "hello", sessionId, ...extra }));
      // Sent before the sign-in is checked: answered after the welcome, not dropped.
      ws.send(JSON.stringify({ type: "ping", t0: 1 }));
    });
    return { ws, welcome, messages };
  }

  it("names a signed-in browser by its server nickname and hands it a room token", async () => {
    fakeMembers(50);
    const { ws, welcome, messages } = hello(room.id, { accountToken: signAccountToken(ana) });
    const msg = await welcome;
    expect(msg.canEdit).toBe(true);
    expect(verifyJoinToken(msg.joinToken, { sid: room.id, gid: "g1" })).toMatchObject({ name: "Ana (owls)", userId: "111" });
    await new Promise((r) => setTimeout(r, 100));
    const types = messages.map((m) => m.type);
    expect(types).toContain("pong");
    expect(types.indexOf("pong")).toBeGreaterThan(types.indexOf("welcome"));
    ws.close();
  });

  it("lets a signed-in person who can't see the channel in only as a guest", async () => {
    const secret = getOrCreateRoom("g1", "secret", "mods");
    const { ws, welcome } = hello(secret.id, { accountToken: signAccountToken(ana) });
    const msg = await welcome;
    expect(msg.canEdit).toBe(false);
    expect(msg.joinToken).toBeUndefined();
    ws.close();
  });

  it("prefers a working join token over the sign-in", async () => {
    const joinToken = signJoinToken({ sid: room.id, gid: "g1", dn: "Bo", uid: "222", exp: Date.now() + 60_000 });
    const { ws, welcome } = hello(room.id, { joinToken, accountToken: signAccountToken(ana) });
    const msg = await welcome;
    expect(verifyJoinToken(msg.joinToken, { sid: room.id, gid: "g1" })).toMatchObject({ name: "Bo", userId: "222" });
    ws.close();
  });
});
