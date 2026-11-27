import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.js";
import { setStatsOptOut } from "../src/watchtogether/plays.js";
import {
  artistKey,
  formatListened,
  LEFT_NAME,
  personalStats,
  serverStats,
  setNameSource,
  statsForBrowser,
  topArtists,
} from "../src/watchtogether/stats.js";
import { getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";

const NOW = Date.UTC(2026, 10, 27, 20);
const DAY = 86_400_000;

let db: DatabaseSync;
let room: string;
let nextId = 1;

interface Play {
  video?: string;
  title?: string;
  author?: string;
  addedBy?: string | null;
  played?: number;
  outcome?: "finished" | "skipped" | "autoSkipped" | "interrupted" | null;
  endedBy?: string | null;
  daysAgo?: number;
  listeners?: string[];
  guild?: string;
  roomId?: string;
}

/** Writes a play row as the play log would have. */
function play(p: Play = {}): number {
  const id = nextId++;
  const started = NOW - (p.daysAgo ?? 1) * DAY;
  const open = p.outcome === null;
  db.prepare(
    `INSERT INTO plays (id, room_id, guild_id, video_id, title, author, duration_sec, added_by, started_at, ended_at, played_sec, outcome, ended_by)
     VALUES (?, ?, ?, ?, ?, ?, 200, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    p.roomId ?? room,
    p.guild ?? "g1",
    p.video ?? "v1",
    p.title ?? `title ${p.video ?? "v1"}`,
    p.author ?? "Artist",
    p.addedBy === undefined ? "u1" : p.addedBy,
    started,
    open ? null : started + (p.played ?? 200) * 1000,
    p.played ?? 200,
    open ? null : (p.outcome ?? "finished"),
    p.endedBy ?? null,
  );
  for (const user of p.listeners ?? []) {
    db.prepare("INSERT INTO play_listeners (play_id, user_id) VALUES (?, ?)").run(id, user);
  }
  return id;
}

beforeEach(() => {
  resetStore();
  db = openDatabase(":memory:");
  openStore(db);
  room = getOrCreateRoom("g1", "g1-ch").id;
  nextId = 1;
});

afterEach(() => {
  setNameSource(async () => new Map());
  resetStore();
  db.close();
});

describe("what counts as a play", () => {
  it("counts plays of 30 s or more, and finished ones however short; leaves out the one still playing", () => {
    play({ video: "a", played: 12, outcome: "finished" }); // a short clip that finished
    play({ video: "b", played: 5, outcome: "skipped" }); // skipped right away
    play({ video: "c", played: 40, outcome: "skipped" });
    play({ video: "d", played: 31, outcome: "interrupted" });
    play({ video: "e", played: 29.9, outcome: "autoSkipped" });
    play({ video: "f", played: 100, outcome: null }); // playing now

    const stats = serverStats("g1", "all", NOW);
    expect(stats.plays).toBe(3);
    expect(stats.tracks).toBe(3);
    expect(stats.topTracks.map((t) => t.videoId).sort()).toEqual(["a", "c", "d"]);
    // Time played counts every ended play, skips included.
    expect(stats.playedSec).toBeCloseTo(12 + 5 + 40 + 31 + 29.9);
  });
});

describe("server stats", () => {
  it("ranks tracks by counted plays, named as they were last played", () => {
    play({ video: "a", title: "old title" });
    play({ video: "a", title: "new title" });
    play({ video: "b" });
    play({ video: "b", played: 3, outcome: "skipped" });
    play({ video: "b", played: 3, outcome: "skipped" });

    const { topTracks } = serverStats("g1", "all", NOW);
    expect(topTracks).toEqual([
      { videoId: "a", title: "new title", author: "Artist", plays: 2 },
      { videoId: "b", title: "title b", author: "Artist", plays: 1 },
    ]);
  });

  it("ranks DJs by counted plays they queued, with finished out of finished or skipped", () => {
    play({ addedBy: "u1", outcome: "finished" });
    play({ addedBy: "u1", outcome: "skipped", played: 60 });
    play({ addedBy: "u1", outcome: "autoSkipped", played: 0 }); // the video's fault, not the DJ's
    play({ addedBy: "u2", outcome: "finished" });
    play({ addedBy: "u2", outcome: "finished" });
    play({ addedBy: "u2", outcome: "finished" });
    play({ addedBy: "u3", outcome: "interrupted", played: 50 });
    play({ addedBy: null }); // opted out

    expect(serverStats("g1", "all", NOW).topDjs).toEqual([
      { userId: "u2", plays: 3, finishRate: 1 },
      { userId: "u1", plays: 2, finishRate: 0.5 },
      { userId: "u3", plays: 1 },
    ]);
  });

  it("ranks listeners by the play time of what played while they were there", () => {
    play({ played: 600, listeners: ["u1", "u2"] });
    play({ played: 300, outcome: "skipped", listeners: ["u2"] });
    play({ played: 100, outcome: null, listeners: ["u3"] }); // still playing

    const stats = serverStats("g1", "all", NOW);
    expect(stats.topListeners).toEqual([
      { userId: "u2", listenedSec: 900 },
      { userId: "u1", listenedSec: 600 },
    ]);
    expect(stats.people).toBe(2);
  });

  it("only looks at the period, and only at this guild, across all its rooms", () => {
    const other = getOrCreateRoom("g1", "g1-other").id;
    play({ video: "recent", daysAgo: 2 });
    play({ video: "second-room", daysAgo: 3, roomId: other });
    play({ video: "weeks", daysAgo: 20 });
    play({ video: "months", daysAgo: 100 });
    play({ video: "years", daysAgo: 800 });
    const elsewhere = getOrCreateRoom("g2", "g2-ch").id;
    play({ video: "other-guild", guild: "g2", roomId: elsewhere });

    const ids = (period: "week" | "month" | "year" | "all") =>
      serverStats("g1", period, NOW).topTracks.map((t) => t.videoId).sort();
    expect(ids("week")).toEqual(["recent", "second-room"]);
    expect(ids("month")).toEqual(["recent", "second-room", "weeks"]);
    expect(ids("year")).toEqual(["months", "recent", "second-room", "weeks"]);
    expect(ids("all")).toEqual(["months", "recent", "second-room", "weeks", "years"]);
  });

  it("is empty when nothing played", () => {
    expect(serverStats("g1", "month", NOW)).toMatchObject({
      plays: 0,
      playedSec: 0,
      tracks: 0,
      people: 0,
      topTracks: [],
      topArtists: [],
      topDjs: [],
      topListeners: [],
    });
  });
});

describe("artists", () => {
  it("treats an artist's Topic and VEVO channels as the artist", () => {
    expect(artistKey("Daft Punk - Topic")).toMatchObject({ name: "Daft Punk", key: "daftpunk" });
    expect(artistKey("DaftPunkVEVO")).toMatchObject({ name: "DaftPunk", key: "daftpunk", vevo: true });
    expect(artistKey("VEVO").name).toBe("VEVO");
  });

  it("merges the channels, named by the most played spelling that isn't VEVO", () => {
    expect(
      topArtists([
        { author: "DaftPunkVEVO", plays: 5 },
        { author: "Daft Punk - Topic", plays: 2 },
        { author: "Daft Punk", plays: 1 },
        { author: "Justice", plays: 6 },
      ]),
    ).toEqual([
      { name: "Daft Punk", plays: 8 },
      { name: "Justice", plays: 6 },
    ]);
  });

  it("are counted from plays in the server stats", () => {
    play({ author: "Daft Punk - Topic" });
    play({ author: "DaftPunkVEVO" });
    play({ author: "Justice", played: 3, outcome: "skipped" });
    expect(serverStats("g1", "all", NOW).topArtists).toEqual([{ name: "Daft Punk", plays: 2 }]);
  });
});

describe("personal stats", () => {
  it("covers what played while they were there, what they queued and what they skipped", () => {
    play({ video: "a", addedBy: "u2", played: 200, listeners: ["u1"] });
    play({ video: "a", addedBy: "u2", played: 200, listeners: ["u1"] });
    play({ video: "b", addedBy: "u1", played: 45, outcome: "skipped", endedBy: "u2", listeners: ["u1"] });
    play({ video: "c", addedBy: "u1", played: 10, outcome: "skipped", endedBy: "u1", listeners: ["u1"] });
    play({ video: "d", addedBy: "u1", played: 200 }); // they queued it but weren't there

    expect(personalStats("g1", "u1", "all", NOW)).toEqual({
      kind: "person",
      period: "all",
      userId: "u1",
      optedOut: false,
      listenedSec: 455,
      heard: 3,
      topTracks: [
        { videoId: "a", title: "title a", author: "Artist", plays: 2 },
        { videoId: "b", title: "title b", author: "Artist", plays: 1 },
      ],
      topArtists: [{ name: "Artist", plays: 3 }],
      queued: 2,
      finishRate: 1 / 3,
      skips: 1,
    });
  });

  it("says when someone opted out, and still shows what was recorded before", () => {
    play({ listeners: ["u1"] });
    setStatsOptOut("g1", "u1", true);
    expect(personalStats("g1", "u1", "all", NOW)).toMatchObject({ optedOut: true, heard: 1 });
  });
});

describe("stats for the site", () => {
  it("names people instead of sending their ids, and says who left", async () => {
    play({ addedBy: "u1", listeners: ["u1", "u2"] });
    setNameSource(async (guildId, ids) => {
      expect(guildId).toBe("g1");
      expect(ids.sort()).toEqual(["u1", "u2"]);
      return new Map([["u1", "Alice"]]);
    });
    const site = await statsForBrowser("g1", serverStats("g1", "all", NOW));
    expect(site).toMatchObject({
      topDjs: [{ name: "Alice", plays: 1, finishRate: 1 }],
      topListeners: [
        { name: "Alice", listenedSec: 200 },
        { name: LEFT_NAME, listenedSec: 200 },
      ],
    });
    expect(JSON.stringify(site)).not.toMatch(/u1|u2/);
    expect(JSON.stringify(await statsForBrowser("g1", personalStats("g1", "u1", "all", NOW)))).not.toContain("u1");
  });
});

describe("formatListened", () => {
  it("uses minutes under an hour, then hours", () => {
    expect(formatListened(0)).toBe("0 min");
    expect(formatListened(45 * 60)).toBe("45 min");
    expect(formatListened(3.46 * 3600)).toBe("3.5 h");
    expect(formatListened(3600)).toBe("1 h");
    expect(formatListened(123.4 * 3600)).toBe("123 h");
  });
});
