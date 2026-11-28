import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { siteCommands } from "../src/bot/siteCommands.js";
import { canonicalZone, roleChoices, zoneChoices } from "../src/bot/settingsSpec.js";
import { config } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { signJoinToken } from "../src/joinToken.js";
import { applyControl, setAutoplay } from "../src/watchtogether/control.js";
import { type Membership, setMemberService } from "../src/watchtogether/members.js";
import { handlePlaylistRequest } from "../src/watchtogether/playlistApi.js";
import { type Actor, type Gated, GUEST, refusal, rightsOf, siteActor } from "../src/watchtogether/rights.js";
import { startServer } from "../src/watchtogether/server.js";
import { type LastAction, onAction, type Session, type Track } from "../src/watchtogether/session.js";
import { getSettings, onSettingsChange, roleDeleted, updateSettings, zoneFor } from "../src/watchtogether/settings.js";
import { forgetGuild, getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import { track } from "./helpers.js";

const G = "g1";
const DJ_ROLE = "role-dj";
const ana: Actor = { userId: "ana", dj: false, admin: false };
const dj: Actor = { userId: "dee", dj: true, admin: false };
const admin: Actor = { userId: "boss", dj: true, admin: true };

let db: DatabaseSync | undefined;
let room: Session;

beforeEach(() => {
  resetStore();
  db = openDatabase(":memory:");
  openStore(db);
  room = getOrCreateRoom(G, "ch1", "music");
});

afterEach(() => {
  setMemberService(undefined);
  resetStore();
  db?.close();
  db = undefined;
});

function by(userId: string, name = userId): Pick<Track, "addedBy"> {
  return { addedBy: { userId, name } };
}

/** A room playing Ana's track, with Bob's then Ana's queued. */
function busyRoom(): void {
  applyControl(room, { kind: "enqueue", tracks: [{ ...track("a1", 60), ...by("ana") }] });
  room.queue.push({ ...track("b1"), ...by("bob") }, { ...track("a2"), ...by("ana") });
  room.current!.addedBy = { userId: "ana", name: "ana" };
}

describe("server settings", () => {
  it("has defaults, keeps changes in the database, and tells listeners", () => {
    expect(getSettings(G)).toEqual({ guests: "control" });
    expect(zoneFor(G)).toBe(config.STATS_TIMEZONE);
    const heard: string[] = [];
    const stop = onSettingsChange((guildId) => heard.push(guildId));
    updateSettings(G, { timeZone: "Asia/Tokyo", djRoleId: DJ_ROLE, guests: "view" }, "boss");
    stop();
    expect(heard).toEqual([G]);
    expect(zoneFor(G)).toBe("Asia/Tokyo");
    expect(getSettings("g2")).toEqual({ guests: "control" });

    // A fresh start reads them back.
    resetStore();
    openStore(db!);
    expect(getSettings(G)).toEqual({ timeZone: "Asia/Tokyo", djRoleId: DJ_ROLE, guests: "view" });
  });

  it("puts back a default with null and leaves out what isn't changed", () => {
    updateSettings(G, { timeZone: "Asia/Tokyo", djRoleId: DJ_ROLE });
    updateSettings(G, { timeZone: null });
    expect(getSettings(G)).toEqual({ djRoleId: DJ_ROLE, guests: "control" });
  });

  it("drops a deleted DJ role, and everything when the bot leaves the server", () => {
    updateSettings(G, { djRoleId: DJ_ROLE, guests: "view" });
    roleDeleted(G, "some-other-role");
    expect(getSettings(G).djRoleId).toBe(DJ_ROLE);
    roleDeleted(G, DJ_ROLE);
    expect(getSettings(G)).toEqual({ guests: "view" });
    forgetGuild(G);
    expect(getSettings(G)).toEqual({ guests: "control" });
  });
});

describe("the DJ rules", () => {
  it("refuse nothing without a DJ role, except guests where they may only watch", () => {
    busyRoom();
    expect(refusal(room, { kind: "clear" }, ana)).toBeUndefined();
    expect(refusal(room, { kind: "skip" }, GUEST)).toBeUndefined();
    updateSettings(G, { guests: "view" });
    expect(refusal(room, { kind: "pause" }, GUEST)).toBe("Guests can only watch in this room.");
    expect(refusal(room, { kind: "pause" }, ana)).toBeUndefined();
    // The room's own actions have no actor.
    expect(refusal(room, { kind: "skip" }, undefined)).toBeUndefined();
  });

  it("keep the disruptive actions for DJs, and leave people their own tracks", () => {
    busyRoom();
    updateSettings(G, { djRoleId: DJ_ROLE });
    const bob: Actor = { userId: "bob", dj: false, admin: false };
    // Open to all.
    const open: Gated[] = [{ kind: "pause" }, { kind: "play" }, { kind: "enqueue", tracks: [track("x")] }, { kind: "skipSegment", startSec: 0 }];
    for (const action of open) {
      expect(refusal(room, action, bob)).toBeUndefined();
    }
    // Ana's track is playing: she may skip it, Bob may not.
    expect(refusal(room, { kind: "skip" }, ana)).toBeUndefined();
    expect(refusal(room, { kind: "skip" }, bob)).toBe("Only DJs can skip other people's tracks here.");
    expect(refusal(room, { kind: "playNow" }, bob)).toBe("Only DJs can skip other people's tracks here.");
    // Queue slot 0 is Bob's, slot 1 Ana's.
    expect(refusal(room, { kind: "remove", index: 0 }, ana)).toBe("Only DJs can remove other people's tracks here.");
    expect(refusal(room, { kind: "remove", index: 1 }, ana)).toBeUndefined();
    expect(refusal(room, { kind: "reorder", from: 0, to: 1 }, ana)).toBe("Only DJs can move other people's tracks here.");
    expect(refusal(room, { kind: "reorder", from: 1, to: 0 }, ana)).toBeUndefined();
    // Always a DJ's.
    expect(refusal(room, { kind: "seek", toSec: 5 }, ana)).toBe("Only DJs can seek here.");
    expect(refusal(room, { kind: "clear" }, ana)).toBe("Only DJs can clear the queue here.");
    expect(refusal(room, { kind: "shuffle" }, ana)).toBe("Only DJs can shuffle the queue here.");
    expect(refusal(room, { kind: "autoplay" }, ana)).toBe("Only DJs can turn autoplay on or off here.");
    expect(refusal(room, { kind: "unrelive" }, ana)).toBe("Only DJs can replay past sessions here.");
    expect(refusal(room, { kind: "undoQueue" }, ana)).toBe("Only DJs can undo that here.");
    // Guests own nothing: pausing is all that's left to them.
    expect(refusal(room, { kind: "pause" }, GUEST)).toBeUndefined();
    expect(refusal(room, { kind: "skip" }, GUEST)).toBe("Only DJs can skip other people's tracks here.");
    // DJs may do it all.
    const disruptive: Gated[] = [{ kind: "skip" }, { kind: "seek", toSec: 5 }, { kind: "clear" }, { kind: "remove", index: 0 }];
    for (const action of disruptive) {
      expect(refusal(room, action, dj)).toBeUndefined();
    }
  });

  it("let someone put back only a track of theirs they removed", () => {
    busyRoom();
    updateSettings(G, { djRoleId: DJ_ROLE });
    applyControl(room, { kind: "remove", index: 0 }, { actor: dj }); // Bob's, by a DJ
    applyControl(room, { kind: "remove", index: 0 }, { actor: ana }); // Ana's own
    expect(refusal(room, { kind: "restore", videoId: "b1" }, ana)).toBe("Only DJs can put back other people's tracks here.");
    expect(refusal(room, { kind: "restore", videoId: "a2" }, ana)).toBeUndefined();
  });

  it("make a refused change do nothing, wherever it comes from", () => {
    busyRoom();
    updateSettings(G, { djRoleId: DJ_ROLE });
    expect(applyControl(room, { kind: "clear" }, { actor: ana })).toBeUndefined();
    expect(room.queue).toHaveLength(2);
    expect(setAutoplay(room, false, { actor: ana })).toBeUndefined();
    expect(room.autoplay).toBe(true);
    expect(applyControl(room, { kind: "clear" }, { actor: dj })).toMatchObject({ kind: "clear", count: 2 });
  });

  it("tell a browser what it may do", () => {
    expect(rightsOf(G, ana)).toEqual({ control: true, dj: true, admin: false });
    updateSettings(G, { djRoleId: DJ_ROLE, guests: "view" });
    expect(rightsOf(G, ana)).toEqual({ control: true, dj: false, admin: false });
    expect(rightsOf(G, dj)).toEqual({ control: true, dj: true, admin: false });
    expect(rightsOf(G, GUEST)).toEqual({ control: false, dj: false, admin: false });
  });

  it("look up a site browser's roles and Manage Server through the bot", async () => {
    members({ dee: { roleIds: [DJ_ROLE] }, boss: { admin: true }, ana: {} });
    expect(await siteActor(G, undefined)).toBe(GUEST);
    // Without a DJ role nobody is a DJ by role, but admins still are.
    expect(await siteActor(G, "dee")).toEqual({ userId: "dee", dj: false, admin: false });
    updateSettings(G, { djRoleId: DJ_ROLE });
    expect(await siteActor(G, "dee")).toEqual({ userId: "dee", dj: true, admin: false });
    expect(await siteActor(G, "boss")).toEqual({ userId: "boss", dj: true, admin: true });
    expect(await siteActor(G, "ana")).toEqual({ userId: "ana", dj: false, admin: false });
    expect(await siteActor(G, "stranger")).toEqual({ userId: "stranger", dj: false, admin: false });
  });
});

/** A member service where each listed user is in G with those roles. */
function members(people: Record<string, { roleIds?: string[]; admin?: boolean }>): void {
  setMemberService({
    async member(guildId, userId): Promise<Membership | null> {
      const p = people[userId];
      if (guildId !== G || !p) return null;
      return { name: userId, guildName: "Night Owls", roleIds: p.roleIds ?? [], admin: p.admin ?? false, canView: async () => true };
    },
    roles: (guildId) =>
      guildId === G
        ? [
            { id: DJ_ROLE, name: "DJ" },
            { id: "role-mods", name: "Mods" },
          ]
        : [],
  });
}

describe("commands and site requests under the DJ rules", () => {
  it("answer with why a command was refused", async () => {
    busyRoom();
    updateSettings(G, { djRoleId: DJ_ROLE });
    const caller = { session: room, name: "Ana", userId: "ana", actor: ana };
    expect(await siteCommands.run(caller, "remove", { position: 1 })).toEqual({ ok: false, error: "Only DJs can remove other people's tracks here." });
    expect(await siteCommands.run(caller, "move", { from: 1, to: 2 })).toEqual({ ok: false, error: "Only DJs can move other people's tracks here." });
    expect(await siteCommands.run(caller, "seek", { time: "0:10" })).toEqual({ ok: false, error: "Only DJs can seek here." });
    expect(await siteCommands.run(caller, "skip", {})).toEqual({ ok: true, text: "Skipped title a1" });
    expect(await siteCommands.run(caller, "skip", {})).toEqual({ ok: false, error: "Only DJs can skip other people's tracks here." });
    expect(await siteCommands.run(caller, "clear", {})).toEqual({ ok: false, error: "Only DJs can clear the queue here." });
    expect(await siteCommands.run(caller, "autoplay", { enabled: false })).toEqual({ ok: false, error: "Only DJs can turn autoplay on or off here." });
  });

  it("refuse site requests that shuffle, clear or jump the queue", async () => {
    busyRoom();
    room.current!.addedBy = { userId: "bob", name: "bob" };
    updateSettings(G, { djRoleId: DJ_ROLE });
    const caller = { session: room, name: "Ana", userId: "ana", actor: ana };
    const follow = () => {};
    expect(await handlePlaylistRequest(caller, { kind: "shuffleQueue" }, follow)).toEqual({ ok: false, error: "Only DJs can shuffle the queue here." });
    expect(await handlePlaylistRequest(caller, { kind: "clearQueue" }, follow)).toEqual({ ok: false, error: "Only DJs can clear the queue here." });
    expect(await handlePlaylistRequest(caller, { kind: "enqueueVideo", videoId: "b1", next: false, now: true }, follow)).toEqual({
      ok: false,
      error: "Only DJs can skip other people's tracks here.",
    });
    expect(room.current!.videoId).toBe("a1");
    expect(await handlePlaylistRequest({ ...caller, actor: dj }, { kind: "shuffleQueue" }, follow)).toMatchObject({ ok: true });
  });
});

describe("/settings", () => {
  it("shows the settings to anyone, and lets only admins change them", async () => {
    members({});
    const anaCaller = { session: room, name: "Ana", userId: "ana", actor: ana };
    const shown = await siteCommands.run(anaCaller, "settings", {});
    expect(shown).toMatchObject({ ok: true, text: expect.stringContaining(`Time zone for stats and Wrapped: ${config.STATS_TIMEZONE} (the default)`) });
    expect(await siteCommands.run(anaCaller, "settings", { guests: "view" })).toEqual({
      ok: false,
      error: "Only people with Manage Server can change this server's settings.",
    });
    expect(getSettings(G).guests).toBe("control");
  });

  it("sets the zone, the DJ role and guests, and posts what changed", async () => {
    members({});
    const posted: LastAction[] = [];
    const stop = onAction((_s, action) => posted.push(action));
    const boss = { session: room, name: "Boss", userId: "boss", actor: admin };
    const reply = await siteCommands.run(boss, "settings", { timezone: "europe/paris", dj_role: "dj", guests: "view" });
    stop();
    expect(reply).toEqual({
      ok: true,
      text: "Changed this server's settings: time zone Europe/Paris · DJ role DJ · guests can only watch",
    });
    expect(posted).toEqual([{ kind: "settings", changes: ["time zone **Europe/Paris**", "DJ role **DJ**", "guests can only watch"], by: "Boss" }]);
    expect(getSettings(G)).toEqual({ timeZone: "Europe/Paris", djRoleId: DJ_ROLE, guests: "view" });

    expect(await siteCommands.run(boss, "settings", { dj_role: "role-mods" })).toMatchObject({ ok: true, text: expect.stringContaining("DJ role Mods") });
    expect(await siteCommands.run(boss, "settings", { timezone: "default", dj_role: "none" })).toEqual({
      ok: true,
      text: `Changed this server's settings: time zone ${config.STATS_TIMEZONE} (the default) · no DJ role`,
    });
    expect(await siteCommands.run(boss, "settings", { dj_role: "none" })).toEqual({ ok: false, error: "Those are the settings already." });
  });

  it("refuses zones and roles that don't exist", async () => {
    members({});
    const boss = { session: room, name: "Boss", userId: "boss", actor: admin };
    expect(await siteCommands.run(boss, "settings", { timezone: "Mars/Olympus" })).toEqual({
      ok: false,
      error: "`Mars/Olympus` isn't a time zone. Pick one from the list, like `Europe/Paris`.",
    });
    expect(await siteCommands.run(boss, "settings", { dj_role: "Wizards" })).toEqual({
      ok: false,
      error: "There's no role `Wizards` here. Pick one from the list, or none.",
    });
  });

  it("suggests zones and roles", async () => {
    members({});
    expect(canonicalZone("america/new york")).toBe("America/New_York");
    expect(canonicalZone("nowhere")).toBeNull();
    expect(zoneChoices("paris")[0]).toEqual({ name: "Europe/Paris", value: "Europe/Paris" });
    expect(zoneChoices("")[0]).toEqual({ name: `Default (${config.STATS_TIMEZONE})`, value: "default" });
    expect(roleChoices(G).map((c) => c.value)).toEqual(["none", DJ_ROLE, "role-mods"]);
    expect(roleChoices(G, "mo").map((c) => c.value)).toEqual(["role-mods"]);
    expect(await siteCommands.choices({ session: room, userId: "boss" }, "settings", "dj_role", {})).toMatchObject({ ok: true });
  });
});

describe("browsers under the DJ rules", () => {
  let app: FastifyInstance;
  let port: number;

  beforeEach(async () => {
    app = await startServer(0);
    port = (app.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await app.close();
  });

  function next(ws: WebSocket, predicate: (msg: any) => boolean): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout waiting for message")), 3_000);
      const onMessage = (raw: Buffer) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (!predicate(msg)) return;
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(msg);
      };
      ws.on("message", onMessage);
    });
  }

  async function connect(userId?: string): Promise<{ ws: WebSocket; welcome: any; rights: any }> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const welcome = next(ws, (m) => m.type === "welcome");
    const rights = next(ws, (m) => m.type === "rights");
    const joinToken = userId ? signJoinToken({ sid: room.id, gid: G, dn: userId, uid: userId }) : undefined;
    ws.send(JSON.stringify({ type: "hello", sessionId: room.id, ...(joinToken ? { joinToken } : {}) }));
    return { ws, welcome: await welcome, rights: (await rights).rights };
  }

  it("get their own id and rights, refusals for what they may not do, and new rights when settings change", async () => {
    members({ ana: {}, dee: { roleIds: [DJ_ROLE] } });
    busyRoom();
    room.current!.addedBy = { userId: "bob", name: "bob" };
    updateSettings(G, { djRoleId: DJ_ROLE });

    const a = await connect("ana");
    expect(a.welcome.userId).toBe("ana");
    expect(a.rights).toEqual({ control: true, dj: false, admin: false });
    const djShown = next(a.ws, (m) => m.type === "presence" && m.members.some((p: { dj?: true }) => p.dj));
    const d = await connect("dee");
    expect(d.rights).toEqual({ control: true, dj: true, admin: false });
    // The room sees who its DJs are: Dee, not Ana.
    expect((await djShown).members).toEqual([
      { id: expect.any(String), displayName: "ana" },
      { id: expect.any(String), displayName: "dee", dj: true },
    ]);
    const guest = await connect();
    expect(guest.welcome.userId).toBeUndefined();

    const refused = next(a.ws, (m) => m.type === "refused");
    a.ws.send(JSON.stringify({ type: "control", action: { kind: "skip" } }));
    expect((await refused).error).toBe("Only DJs can skip other people's tracks here.");
    expect(room.current!.videoId).toBe("a1");

    const skipped = next(d.ws, (m) => m.type === "state" && m.session.current?.videoId === "b1");
    d.ws.send(JSON.stringify({ type: "control", action: { kind: "skip" } }));
    await skipped;

    const watchOnly = next(guest.ws, (m) => m.type === "rights");
    const open = next(a.ws, (m) => m.type === "rights");
    const noDjs = next(a.ws, (m) => m.type === "presence" && !m.members.some((p: { dj?: true }) => p.dj));
    updateSettings(G, { djRoleId: null, guests: "view" });
    await noDjs;
    expect((await watchOnly).rights).toEqual({ control: false, dj: false, admin: false });
    expect((await open).rights).toEqual({ control: true, dj: true, admin: false });
    const guestRefused = next(guest.ws, (m) => m.type === "refused");
    guest.ws.send(JSON.stringify({ type: "control", action: { kind: "pause" } }));
    expect((await guestRefused).error).toBe("Guests can only watch in this room.");
    for (const ws of [a.ws, d.ws, guest.ws]) ws.close();
  });
});

describe("Discord under the DJ rules", () => {
  /** Runs a slash command as someone with these roles (and Manage Server or not); returns its replies. */
  async function slash(name: string, roles: string[], manage = false) {
    const replies: { content?: string; flags?: number }[] = [];
    const interaction = {
      guildId: G,
      channel: null,
      user: { id: "ana" },
      member: { displayName: "Ana", roles: { cache: new Map(roles.map((r) => [r, {}])) } },
      memberPermissions: { has: () => manage },
      options: { getString: () => null, getInteger: () => null, getBoolean: () => null },
      reply: async (r: { content?: string }) => replies.push(r),
      deferReply: async () => {},
      editReply: async (r: { content?: string }) => replies.push(r),
      followUp: async () => ({ id: "player", delete: async () => {}, edit: async () => {} }),
    };
    const { commands } = await import("../src/bot/commands.js");
    await commands.find((c) => c.data.name === name)!.execute(interaction as never, room);
    return replies;
  }

  it("refuses a member without the DJ role, privately, and lets DJs and admins through", async () => {
    busyRoom();
    updateSettings(G, { djRoleId: DJ_ROLE });
    const [refused] = await slash("clear", []);
    expect(refused).toMatchObject({ content: "Only DJs can clear the queue here." });
    expect(room.queue).toHaveLength(2);
    const [shuffled] = await slash("shuffle", [DJ_ROLE]);
    expect(shuffled?.content).toMatch(/shuffled/i);
    await slash("clear", [], true);
    expect(room.queue).toHaveLength(0);
  });
});
