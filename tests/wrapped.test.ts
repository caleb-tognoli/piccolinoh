import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.js";
import { periodFromKey } from "../src/watchtogether/calendar.js";
import { setStatsOptOut } from "../src/watchtogether/plays.js";
import { LEFT_NAME, setNameSource } from "../src/watchtogether/stats.js";
import { getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import {
  CROWD_PLEASER_MIN,
  wrapped,
  wrappedForBrowser,
  wrappedIsEmpty,
  wrappedPeriods,
  wrappedYou,
} from "../src/watchtogether/wrapped.js";

const UTC = "UTC";
const NOV = periodFromKey("2026-11", UTC)!;
const NOW = Date.UTC(2026, 10, 28, 12);
const MIN = 60_000;

let db: DatabaseSync;
let room: string;
let other: string;
let nextId = 1;

interface Play {
  at: number;
  video?: string;
  author?: string;
  addedBy?: string | null;
  played?: number;
  outcome?: "finished" | "skipped" | "autoSkipped" | "interrupted" | null;
  endedBy?: string;
  listeners?: string[];
  roomId?: string;
  guild?: string;
  /** Queued by replaying a past session. */
  replayed?: boolean;
}

function play(p: Play): void {
  const id = nextId++;
  const played = p.played ?? 200;
  const open = p.outcome === null;
  db.prepare(
    `INSERT INTO plays (id, room_id, guild_id, video_id, title, author, duration_sec, added_by, started_at, ended_at, played_sec, outcome, ended_by, replayed)
     VALUES (?, ?, ?, ?, ?, ?, 200, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    p.roomId ?? room,
    p.guild ?? "g1",
    p.video ?? "v1",
    `title ${p.video ?? "v1"}`,
    p.author ?? "Artist",
    p.addedBy === undefined ? "u1" : p.addedBy,
    p.at,
    open ? null : p.at + played * 1000,
    played,
    open ? null : (p.outcome ?? "finished"),
    p.endedBy ?? null,
    p.replayed ? 1 : 0,
  );
  for (const user of p.listeners ?? []) db.prepare("INSERT INTO play_listeners (play_id, user_id) VALUES (?, ?)").run(id, user);
}

const day = (d: number, h = 20, m = 0) => Date.UTC(2026, 10, d, h, m);

beforeEach(() => {
  resetStore();
  db = openDatabase(":memory:");
  openStore(db);
  room = getOrCreateRoom("g1", "ch-music", "music").id;
  other = getOrCreateRoom("g1", "ch-chill", "chill").id;
  nextId = 1;
});

afterEach(() => {
  setNameSource(async () => new Map());
  resetStore();
  db.close();
});

describe("Wrapped totals", () => {
  it("counts the period's plays the way /stats does, and nothing outside it", () => {
    play({ at: day(2), video: "a", listeners: ["u1", "u2"] });
    play({ at: day(3), video: "a", played: 10, outcome: "skipped" }); // too short to count
    play({ at: day(4), video: "b", played: 10, outcome: "finished" }); // a short clip that finished counts
    play({ at: Date.UTC(2026, 9, 31, 23), video: "c" }); // October
    play({ at: day(5), video: "d", outcome: null }); // still playing
    play({ at: day(6), video: "e", guild: "g2" });
    const w = wrapped({ guildId: "g1" }, NOV, UTC, NOW);
    expect(w).toMatchObject({ plays: 2, playedSec: 220, tracks: 2, people: 2, running: true, scope: "server" });
    expect(w.topTracks.map((t) => t.videoId)).toEqual(["a", "b"]);
  });

  it("narrows to one room", () => {
    play({ at: day(2), video: "a" });
    play({ at: day(2, 22), video: "b", roomId: other });
    const w = wrapped({ guildId: "g1", roomId: other }, NOV, UTC, NOW);
    expect(w.scope).toBe("room");
    expect(w.topTracks.map((t) => t.videoId)).toEqual(["b"]);
  });

  it("says when it's still running and when the log started partway", () => {
    play({ at: day(20) });
    const w = wrapped({ guildId: "g1" }, NOV, UTC, day(25));
    expect(w.running).toBe(true);
    expect(w.since).toBe(day(20));
    const q4 = wrapped({ guildId: "g1" }, periodFromKey("2026-Q4", UTC)!, UTC, day(25));
    expect(q4.since).toBe(day(20));
  });

  it("has no 'since' once the log covers the whole period", () => {
    play({ at: Date.UTC(2026, 9, 2) });
    play({ at: day(2) });
    expect(wrapped({ guildId: "g1" }, NOV, UTC, NOW).since).toBeUndefined();
  });

  it("is empty with no plays", () => {
    const w = wrapped({ guildId: "g1" }, NOV, UTC, NOW);
    expect(wrappedIsEmpty(w)).toBe(true);
    expect(w.longestSession).toBeUndefined();
    expect(w.peakHour).toBeUndefined();
  });
});

describe("Wrapped moments", () => {
  it("finds the longest stretch of music in one room, breaks included up to 15 minutes", () => {
    // Room 1: 20:00, 20:10 (after a 6m40 gap), then a 30-minute break.
    play({ at: day(2, 20, 0) });
    play({ at: day(2, 20, 10) });
    play({ at: day(2, 21, 0) });
    // Room 2: three tracks back to back the same evening, a longer stretch.
    play({ at: day(2, 20, 0), roomId: other });
    play({ at: day(2, 20, 3), roomId: other, played: 600 });
    play({ at: day(2, 20, 20), roomId: other });
    const s = wrapped({ guildId: "g1" }, NOV, UTC, NOW).longestSession!;
    expect(s.roomId).toBe(other);
    expect(s.plays).toBe(3);
    expect(s.start).toBe(day(2, 20, 0));
    expect(s.end).toBe(day(2, 20, 20) + 200_000);
  });

  it("finds the busiest day and the peak hour by time played", () => {
    play({ at: day(3, 9), played: 100 });
    play({ at: day(4, 21), played: 300 });
    play({ at: day(4, 22), played: 300 });
    const w = wrapped({ guildId: "g1" }, NOV, UTC, NOW);
    expect(w.busiestDay).toEqual({ day: "2026-11-04", playedSec: 600, plays: 2 });
    expect(w.peakHour?.hour).toBe(21);
    expect(w.peakHour?.share).toBeCloseTo(300 / 700);
  });

  it("uses the stats time zone for days and hours", () => {
    play({ at: Date.UTC(2026, 10, 4, 23, 30) });
    const w = wrapped({ guildId: "g1" }, periodFromKey("2026-11", "Europe/Paris")!, "Europe/Paris", NOW);
    expect(w.busiestDay?.day).toBe("2026-11-05");
    expect(w.peakHour?.hour).toBe(0);
  });

  it("names the first counted song", () => {
    play({ at: day(1, 10), video: "short", played: 5, outcome: "skipped" });
    play({ at: day(1, 11), video: "first", addedBy: "u7" });
    expect(wrapped({ guildId: "g1" }, NOV, UTC, NOW).firstSong).toMatchObject({ videoId: "first", addedBy: "u7", startedAt: day(1, 11) });
  });

  it("finds the most skipped track, needing two skips", () => {
    play({ at: day(2), video: "once", outcome: "skipped", played: 40 });
    expect(wrapped({ guildId: "g1" }, NOV, UTC, NOW).mostSkipped).toBeUndefined();
    play({ at: day(3), video: "meh", outcome: "skipped", played: 40 });
    play({ at: day(4), video: "meh", outcome: "skipped", played: 5 });
    expect(wrapped({ guildId: "g1" }, NOV, UTC, NOW).mostSkipped).toMatchObject({ videoId: "meh", skips: 2 });
  });

  it("finds the crowd-pleaser among DJs with enough ended tracks", () => {
    for (let i = 0; i < CROWD_PLEASER_MIN; i++) {
      play({ at: day(2, 10, i), addedBy: "good", outcome: i === 0 ? "skipped" : "finished", played: 40 });
      play({ at: day(3, 10, i), addedBy: "ok", outcome: i < 3 ? "skipped" : "finished", played: 40 });
    }
    play({ at: day(4), addedBy: "few" }); // 100%, but too few
    expect(wrapped({ guildId: "g1" }, NOV, UTC, NOW).crowdPleaser).toEqual({ userId: "good", finishRate: 0.9, ended: 10 });
  });

  it("doesn't credit replayed plays to their adder", () => {
    for (let i = 0; i < CROWD_PLEASER_MIN; i++) play({ at: day(2, 10, i), addedBy: "u9", replayed: true });
    play({ at: day(3), addedBy: "u1" });
    const w = wrapped({ guildId: "g1" }, NOV, UTC, NOW);
    expect(w.topDjs.map((d) => d.userId)).toEqual(["u1"]);
    expect(w.crowdPleaser).toBeUndefined();
    expect(w.firstSong).not.toHaveProperty("addedBy");
    expect(w.plays).toBe(CROWD_PLEASER_MIN + 1);
  });

  it("finds the track replayed most in one day", () => {
    play({ at: day(5, 10), video: "loop" });
    play({ at: day(5, 11), video: "loop" });
    play({ at: day(5, 12), video: "loop" });
    play({ at: day(6, 12), video: "loop" });
    play({ at: day(6, 13), video: "two" });
    play({ at: day(6, 14), video: "two" });
    expect(wrapped({ guildId: "g1" }, NOV, UTC, NOW).mostReplayed).toMatchObject({ videoId: "loop", plays: 3, day: "2026-11-05" });
  });
});

describe("Wrapped for one person", () => {
  it("adds up what they heard, queued and skipped, and their rank", () => {
    play({ at: day(2), video: "a", addedBy: "me", listeners: ["me", "top"] });
    play({ at: day(3), video: "b", addedBy: "top", listeners: ["top"] });
    play({ at: day(4), video: "c", outcome: "skipped", endedBy: "me", played: 40, listeners: ["me", "top"] });
    const you = wrappedYou({ guildId: "g1" }, NOV, "me");
    expect(you).toMatchObject({ listenedSec: 240, heard: 2, queued: 1, skips: 1, rank: { place: 2, of: 2 }, optedOut: false });
    expect(you.topTracks.map((t) => t.videoId)).toEqual(["a", "c"]);
  });

  it("has no rank for someone who didn't listen, and says when they opted out", () => {
    play({ at: day(2), listeners: ["top"] });
    setStatsOptOut("g1", "ghost", true);
    const you = wrappedYou({ guildId: "g1" }, NOV, "ghost");
    expect(you.rank).toBeUndefined();
    expect(you.optedOut).toBe(true);
  });
});

describe("Wrapped periods", () => {
  it("offers the periods that have plays, newest first", () => {
    play({ at: Date.UTC(2026, 8, 10) });
    play({ at: day(2) });
    play({ at: day(3), roomId: other });
    expect(wrappedPeriods({ guildId: "g1" }, UTC, NOW).map((p) => p.key)).toEqual(["2026-11", "2026-Q4", "2026", "2026-09", "2026-Q3"]);
    expect(wrappedPeriods({ guildId: "g1", roomId: other }, UTC, NOW).map((p) => p.key)).toEqual(["2026-11", "2026-Q4", "2026"]);
    expect(wrappedPeriods({ guildId: "g2" }, UTC, NOW)).toEqual([]);
  });
});

describe("Wrapped for browsers", () => {
  it("names people, drops ids, and names the room of a server-wide session", async () => {
    setNameSource(async (_g, ids) => new Map(ids.filter((id) => id !== "gone").map((id) => [id, `name-${id}`])));
    play({ at: day(2, 20, 0), addedBy: "gone", listeners: ["u1"] });
    play({ at: day(2, 20, 4), addedBy: "u1", listeners: ["u1"] });
    const site = await wrappedForBrowser("g1", wrapped({ guildId: "g1" }, NOV, UTC, NOW));
    expect(site.topDjs.map((d) => d.name).sort()).toEqual(["name-u1", LEFT_NAME]);
    expect(site.topListeners).toEqual([{ name: "name-u1", listenedSec: 400 }]);
    expect(site.firstSong?.addedBy).toBe(LEFT_NAME);
    expect(site.longestSession).toMatchObject({ room: "music", plays: 2 });
    expect(JSON.stringify(site)).not.toContain(room);
  });
});
