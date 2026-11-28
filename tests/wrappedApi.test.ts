import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { signJoinToken } from "../src/joinToken.js";
import { periodContaining } from "../src/watchtogether/calendar.js";
import { setNameSource } from "../src/watchtogether/stats.js";
import { getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import { wrappedReply } from "../src/watchtogether/wrappedApi.js";
import { signWrappedLink, verifyWrappedLink, WRAPPED_LINK_TTL_MS } from "../src/wrappedLink.js";

let db: DatabaseSync;
let room: string;
const now = Date.now();
const period = periodContaining("month", now, config.STATS_TIMEZONE).key;

function play(at: number, listeners: string[] = [], roomId = room): void {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO plays (room_id, guild_id, video_id, title, author, duration_sec, added_by, started_at, ended_at, played_sec, outcome)
       VALUES (?, 'g1', 'v1', 'Song', 'Artist', 200, 'u1', ?, ?, 200, 'finished')`,
    )
    .run(roomId, at, at + 200_000);
  for (const u of listeners) db.prepare("INSERT INTO play_listeners (play_id, user_id) VALUES (?, ?)").run(lastInsertRowid, u);
}

beforeEach(() => {
  resetStore();
  db = openDatabase(":memory:");
  openStore(db);
  room = getOrCreateRoom("g1", "ch1", "music").id;
  setNameSource(async (_g, ids) => new Map(ids.map((id) => [id, `name-${id}`])));
});

afterEach(() => {
  setNameSource(async () => new Map());
  resetStore();
  db.close();
});

describe("Wrapped links", () => {
  it("round-trips and expires", () => {
    const t = signWrappedLink({ guildId: "g1", roomId: "r1", period: "2026-11", guildName: "Guild", channelName: "music" }, now);
    expect(verifyWrappedLink(t, now)).toEqual({ guildId: "g1", roomId: "r1", period: "2026-11", guildName: "Guild", channelName: "music" });
    expect(verifyWrappedLink(t, now + WRAPPED_LINK_TTL_MS + 1)).toBeNull();
  });

  it("refuses tampering, and join tokens", () => {
    const t = signWrappedLink({ guildId: "g1", period: "2026" }, now);
    const [payload, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ gid: "g2", p: "2026", exp: now + 1000 })).toString("base64url");
    expect(verifyWrappedLink(`${forged}.${sig}`, now)).toBeNull();
    expect(verifyWrappedLink(`${payload}.x${sig}`, now)).toBeNull();
    const join = signJoinToken({ sid: "s", gid: "g1", dn: "Me", uid: "u1" });
    expect(verifyWrappedLink(join, now)).toBeNull();
  });
});

describe("POST /api/wrapped", () => {
  it("serves a server's Wrapped with names", async () => {
    play(now - 60_000, ["u2"]);
    const reply = await wrappedReply({ t: signWrappedLink({ guildId: "g1", period, guildName: "Guild" }) });
    expect(reply.status).toBe(200);
    if (reply.status !== 200) return;
    expect(reply.body.guildName).toBe("Guild");
    expect(reply.body.wrapped.plays).toBe(1);
    expect(reply.body.wrapped.topListeners).toEqual([{ name: "name-u2", listenedSec: 200 }]);
    expect(reply.body.you).toBeUndefined();
  });

  it("adds your cards for a join token from the same server only", async () => {
    play(now - 60_000, ["u2"]);
    const t = signWrappedLink({ guildId: "g1", period });
    const otherServer = signJoinToken({ sid: "x", gid: "g2", dn: "Elsewhere", uid: "u2" });
    const guest = signJoinToken({ sid: room, gid: "g1", dn: "Guest" });
    const mine = signJoinToken({ sid: room, gid: "g1", dn: "Two", uid: "u2" });
    const reply = await wrappedReply({ t, me: [otherServer, "junk", guest, mine] });
    if (reply.status !== 200) throw new Error(`status ${reply.status}`);
    expect(reply.body.you).toMatchObject({ name: "Two", listenedSec: 200, rank: { place: 1, of: 1 } });
    expect(JSON.stringify(reply.body.you)).not.toContain("u2");
    const none = await wrappedReply({ t, me: [otherServer] });
    expect(none.status === 200 && none.body.you).toBeFalsy();
  });

  it("narrows to the link's room", async () => {
    const other = getOrCreateRoom("g1", "ch2", "chill").id;
    play(now - 60_000);
    play(now - 50_000, [], other);
    const reply = await wrappedReply({ t: signWrappedLink({ guildId: "g1", roomId: other, period, channelName: "chill" }) });
    if (reply.status !== 200) throw new Error(`status ${reply.status}`);
    expect(reply.body.wrapped.plays).toBe(1);
    expect(reply.body.wrapped.scope).toBe("room");
    expect(reply.body.channelName).toBe("chill");
  });

  it("refuses bad bodies and bad links", async () => {
    expect((await wrappedReply({})).status).toBe(400);
    expect((await wrappedReply({ t: "nope" })).status).toBe(403);
    expect((await wrappedReply({ t: signWrappedLink({ guildId: "g1", period: "someday" }) })).status).toBe(403);
  });
});
