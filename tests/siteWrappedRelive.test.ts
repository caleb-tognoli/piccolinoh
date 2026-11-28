// /wrapped and /relive on the site: the Stats panel's Wrapped links, and the
// command box's loaded choices and replies.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { plainText, siteCommands } from "../src/bot/siteCommands.js";
import { config } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { MIN_TRACKS } from "../src/watchtogether/pastSessions.js";
import { setViewerSource } from "../src/watchtogether/plays.js";
import type { Session } from "../src/watchtogether/session.js";
import { getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import { roomWrapped, roomWrappedLinks, setGuildNameSource } from "../src/watchtogether/wrappedLinks.js";
import { verifyWrappedLink } from "../src/wrappedLink.js";

// Plays sit mid-month, so they fall in the same month in any time zone.
const NOW = Date.UTC(2026, 10, 28, 12);
const MIN = 60_000;

let db: DatabaseSync;
let room: Session;
let other: Session;
let nextId = 1;

function play(roomId: string, at: number): void {
  const id = nextId++;
  db.prepare(
    `INSERT INTO plays (id, room_id, guild_id, video_id, title, author, duration_sec, added_by, started_at, ended_at, played_sec, outcome)
     VALUES (?, ?, 'g1', ?, ?, 'Artist', 200, 'u1', ?, ?, 200, 'finished')`,
  ).run(id, roomId, `v${id}`, `title v${id}`, at, at + 200_000);
}

/** A past session: enough plays a few minutes apart. */
function session(roomId: string, at: number): void {
  for (let i = 0; i < MIN_TRACKS; i++) play(roomId, at + i * 4 * MIN);
}

const tokenOf = (url: string) => url.split("#wrapped/")[1]!;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetStore();
  db = openDatabase(":memory:");
  openStore(db);
  room = getOrCreateRoom("g1", "ch-music", "music");
  other = getOrCreateRoom("g1", "ch-chill", "chill");
  setViewerSource(() => []);
  setGuildNameSource((id) => (id === "g1" ? "Piccolo Club" : undefined));
  nextId = 1;
});

afterEach(() => {
  setGuildNameSource(() => undefined);
  resetStore();
  db.close();
  vi.useRealTimers();
});

describe("Wrapped links for the Stats panel", () => {
  beforeEach(() => {
    session(room.id, Date.UTC(2026, 10, 10, 20));
    session(other.id, Date.UTC(2026, 8, 12, 20));
  });

  it("offers the room's periods, newest first, signed for the room", () => {
    const links = roomWrappedLinks(room, false);
    expect(links.map((l) => l.label)).toEqual(["November 2026 (so far)", "Q4 2026 (so far)", "2026 (so far)"]);
    expect(verifyWrappedLink(tokenOf(links[0]!.url))).toEqual({
      guildId: "g1",
      roomId: room.id,
      period: "2026-11",
      guildName: "Piccolo Club",
      channelName: "music",
      timeZone: config.STATS_TIMEZONE,
    });
  });

  it("offers the whole server's periods, without a room or channel", () => {
    const links = roomWrappedLinks(room, true);
    // The current month, quarter and year first, then the ones before (as Discord's /wrapped offers them).
    expect(links.map((l) => l.key)).toEqual(["2026-11", "2026-Q4", "2026", "2026-09", "2026-Q3"]);
    const september = links.find((l) => l.key === "2026-09")!;
    expect(verifyWrappedLink(tokenOf(september.url))).toEqual({ guildId: "g1", period: "2026-09", guildName: "Piccolo Club", timeZone: config.STATS_TIMEZONE });
  });

  it("offers nothing where nothing played", () => {
    const quiet = getOrCreateRoom("g1", "ch-quiet", "quiet");
    expect(roomWrappedLinks(quiet, false)).toEqual([]);
  });

  it("gives one period's story, this month by default, and says when it's empty", () => {
    expect(roomWrapped(room, false, undefined)).toMatchObject({ label: "November 2026 (so far)" });
    expect(roomWrapped(room, false, "2026-09")).toBe("Nothing was played in #music in September 2026.");
    expect(roomWrapped(room, true, "2026-09")).toMatchObject({ label: "September 2026" });
    expect(roomWrapped(room, false, "someday")).toBe("Pick a period from the list.");
  });
});

describe("/wrapped and /relive in the command box", () => {
  const guest = () => ({ session: room });
  const alice = () => ({ session: room, name: "Alice", userId: "u1" });

  it("loads /wrapped's periods for the channel or the server, for anyone", async () => {
    session(other.id, Date.UTC(2026, 8, 12, 20));
    session(room.id, Date.UTC(2026, 10, 10, 20));
    const channel = await siteCommands.choices(guest(), "wrapped", "period", {});
    expect(channel).toEqual({
      ok: true,
      choices: [
        { name: "November 2026 (so far)", value: "2026-11" },
        { name: "Q4 2026 (so far)", value: "2026-Q4" },
        { name: "2026 (so far)", value: "2026" },
      ],
    });
    const server = await siteCommands.choices(guest(), "wrapped", "period", { server: true, period: 5 });
    expect(server.ok && server.choices.map((c) => c.value)).toContain("2026-09");
  });

  it("answers /wrapped with a toast that opens the story", async () => {
    session(room.id, Date.UTC(2026, 10, 10, 20));
    const reply = await siteCommands.run(guest(), "wrapped", { period: "2026-11" });
    expect(reply).toMatchObject({ ok: true, text: "Wrapped for November 2026 (so far) is ready" });
    const url = reply.ok ? reply.open! : "";
    expect(verifyWrappedLink(tokenOf(url))).toMatchObject({ roomId: room.id, period: "2026-11" });
    expect(await siteCommands.run(guest(), "wrapped", { period: "2026-09" })).toEqual({
      ok: false,
      error: "Nothing was played in #music in September 2026.",
    });
  });

  it("keeps /relive for named browsers, offers the newest sessions and replays one with an undo", async () => {
    session(room.id, NOW - 26 * 60 * MIN);
    expect(await siteCommands.choices(guest(), "relive", "session", {})).toMatchObject({ ok: false, error: /join link/ });
    const loaded = await siteCommands.choices(alice(), "relive", "session", {});
    expect(loaded.ok && loaded.choices).toEqual([{ name: expect.stringMatching(/^yesterday · 3 tracks/), value: "1" }]);

    const reply = await siteCommands.run(alice(), "relive", { session: "1" });
    expect(reply).toMatchObject({ ok: true, undo: "relive", text: expect.stringMatching(/^Replayed the session from \w{3} \d+ \w{3}, \d\d:\d\d \(3 tracks\)$/) });
    expect(room.current).toMatchObject({ videoId: "v1" });
    expect((await siteCommands.run(alice(), "relive", { session: "99" })).ok).toBe(false);
  });

  it("refuses choices for options that don't load them", async () => {
    expect(await siteCommands.choices(alice(), "seek", "time", {})).toMatchObject({ ok: false });
    expect(await siteCommands.choices(alice(), "nope", "x", {})).toMatchObject({ ok: false, error: /no \/nope/ });
  });
});

describe("plainText", () => {
  it("writes Discord timestamps out as dates", () => {
    expect(plainText("from <t:1764000000:f> on", "UTC")).toBe("from Mon 24 Nov, 16:00 on");
  });
});
