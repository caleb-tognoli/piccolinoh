import type { DatabaseSync } from "node:sqlite";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ago, choiceName, sessionChoices, span } from "../src/bot/relive.js";
import { openDatabase } from "../src/db.js";
import { applyControl, RELIVE_UNDO_MS } from "../src/watchtogether/control.js";
import {
  listPastSessions,
  MIN_TRACKS,
  pastSession,
  relive,
  replayTracks,
  SESSION_GAP_MS,
  unrelive,
} from "../src/watchtogether/pastSessions.js";
import { setViewerSource } from "../src/watchtogether/plays.js";
import type { Session } from "../src/watchtogether/session.js";
import { personalStats, serverStats, setNameSource } from "../src/watchtogether/stats.js";
import { getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import { track } from "./helpers.js";

const NOW = Date.UTC(2026, 10, 27, 20);
const MIN = 60_000;
const HOUR = 60 * MIN;

let db: DatabaseSync;
let room: Session;
let nextId = 1;

interface Play {
  video?: string;
  addedBy?: string | null;
  /** Start, in minutes before NOW. */
  minAgo: number;
  played?: number;
  outcome?: "finished" | "skipped" | "autoSkipped" | "interrupted" | null;
  endedBy?: string | null;
  listeners?: string[];
  guild?: string;
}

function play(p: Play): number {
  const id = nextId++;
  const started = NOW - p.minAgo * MIN;
  const open = p.outcome === null;
  db.prepare(
    `INSERT INTO plays (id, room_id, guild_id, video_id, title, author, duration_sec, added_by, started_at, ended_at, played_sec, outcome, ended_by)
     VALUES (?, ?, ?, ?, ?, 'Artist', 200, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    room.id,
    p.guild ?? "g1",
    p.video ?? `v${id}`,
    `title ${p.video ?? `v${id}`}`,
    p.addedBy === undefined ? "u1" : p.addedBy,
    started,
    open ? null : started + (p.played ?? 200) * 1000,
    p.played ?? 200,
    open ? null : (p.outcome ?? "finished"),
    p.endedBy ?? null,
  );
  for (const user of p.listeners ?? []) db.prepare("INSERT INTO play_listeners (play_id, user_id) VALUES (?, ?)").run(id, user);
  return id;
}

/** `count` plays a few minutes apart, the first starting `minAgo` minutes before NOW. */
function session(minAgo: number, count = MIN_TRACKS, extra: Partial<Play> = {}): number[] {
  return Array.from({ length: count }, (_, i) => play({ minAgo: minAgo - i * 4, ...extra }));
}

const NAMES: Record<string, string> = { u1: "Alice", u2: "Bob", u3: "Cleo" };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetStore();
  db = openDatabase(":memory:");
  openStore(db);
  room = getOrCreateRoom("g1", "g1-ch");
  room.clients.add({ close() {} } as unknown as WebSocket);
  setViewerSource(() => []);
  setNameSource(async (_g, ids) => new Map(ids.flatMap((id) => (NAMES[id] ? [[id, NAMES[id]] as const] : []))));
  nextId = 1;
});

afterEach(() => {
  resetStore();
  db.close();
  vi.useRealTimers();
});

describe("cutting sessions", () => {
  it("splits plays at breaks of 4 hours or more, newest first", () => {
    const older = session(3 * 24 * 60);
    // Just under the gap after the older one's last track ends: still the same session.
    const lastEnd = NOW - (3 * 24 * 60 - (MIN_TRACKS - 1) * 4) * MIN + 200_000;
    play({ minAgo: (NOW - (lastEnd + SESSION_GAP_MS - MIN)) / MIN });
    const newer = session(24 * 60);
    const { sessions, more } = listPastSessions("g1");
    expect(sessions.map((s) => s.id)).toEqual([newer[0], older[0]]);
    expect(sessions[1]!.tracks).toBe(MIN_TRACKS + 1);
    expect(more).toBe(false);
  });

  it("leaves out small sessions, other servers, and the one still going", () => {
    session(5 * 24 * 60, MIN_TRACKS - 1); // too small
    session(4 * 24 * 60, MIN_TRACKS, { guild: "g2" });
    session(3 * HOUR / MIN); // ended under 4 h ago
    session(10 * 24 * 60, MIN_TRACKS, { outcome: null }); // a play left open
    expect(listPastSessions("g1").sessions).toEqual([]);
  });

  it("doesn't count tracks that couldn't play", () => {
    session(2 * 24 * 60, MIN_TRACKS - 1);
    play({ minAgo: 2 * 24 * 60 - 30, outcome: "autoSkipped" });
    expect(listPastSessions("g1").sessions).toEqual([]);
  });

  it("filters by start and pages", () => {
    const ids = [5, 4, 3, 2].map((d) => session(d * 24 * 60)[0]);
    const page = listPastSessions("g1", { limit: 2 });
    expect(page.sessions.map((s) => s.id)).toEqual([ids[3], ids[2]]);
    expect(page.more).toBe(true);
    const next = listPastSessions("g1", { limit: 2, beforeMs: page.sessions[1]!.startMs });
    expect(next.sessions.map((s) => s.id)).toEqual([ids[1], ids[0]]);
    const day = listPastSessions("g1", { afterMs: NOW - 4.5 * 24 * HOUR, beforeMs: NOW - 3.5 * 24 * HOUR });
    expect(day.sessions.map((s) => s.id)).toEqual([ids[1]]);
  });

  it("names who was there, most listening first", () => {
    play({ minAgo: 2000, listeners: ["u2"] });
    play({ minAgo: 1996, listeners: ["u2", "u3"] });
    play({ minAgo: 1992, listeners: ["u2"], played: 20, outcome: "skipped" });
    const [s] = listPastSessions("g1").sessions;
    expect(s).toMatchObject({ people: ["u2", "u3"], peopleCount: 2, opener: "title v1" });
  });
});

describe("replaying", () => {
  async function tracksOf(id: number) {
    const found = pastSession("g1", id)!;
    return replayTracks("g1", found.session, found.plays);
  }

  it("queues each track by its original adder, with how it went then", async () => {
    const start = NOW - 2000 * MIN;
    play({ minAgo: 2000, listeners: ["u2", "u3"] });
    play({ minAgo: 1996, addedBy: "u2", played: 42, outcome: "skipped", endedBy: "u3" });
    play({ minAgo: 1992, addedBy: null, played: 30, outcome: "interrupted" });
    play({ minAgo: 1990, outcome: "autoSkipped" });
    const tracks = await tracksOf(1);
    expect(tracks).toHaveLength(3);
    expect(tracks[0]).toMatchObject({
      videoId: "v1",
      addedBy: { userId: "u1", name: "Alice" },
      replay: { sessionStartMs: start, atMs: start, listeners: ["Bob", "Cleo"], end: { how: "finished" } },
    });
    expect(tracks[1]!.replay!.end).toEqual({ how: "skipped", by: "Cleo", playedSec: 42 });
    expect(tracks[2]).not.toHaveProperty("addedBy");
    expect(tracks[2]!.replay!.end).toEqual({ how: "interrupted", playedSec: 30 });
  });

  it("replaces the queue and starts now; the current track counts as skipped by whoever did it", async () => {
    const [id] = session(2 * 24 * 60);
    applyControl(room, { kind: "enqueue", tracks: [track("now", 300), track("q1"), track("q2")] }, { by: "Bob", userId: "u2" });
    vi.advanceTimersByTime(30_000);
    const outcome = await relive(room, id!, { by: "Cleo", userId: "u3" });
    expect(outcome).toMatchObject({ kind: "relive", count: MIN_TRACKS, replaced: 3, by: "Cleo" });
    expect(room.current?.videoId).toBe("v1");
    expect(room.current?.addedBy?.name).toBe("Alice");
    expect(room.queue.map((t) => t.videoId)).toEqual(["v2", "v3"]);
    const skipped = db.prepare("SELECT outcome, ended_by FROM plays WHERE video_id = 'now'").get();
    expect(skipped).toEqual({ outcome: "skipped", ended_by: "u3" });
  });

  it("marks replayed plays, which don't count toward their adder's picks", async () => {
    const [id] = session(2 * 24 * 60, MIN_TRACKS, { listeners: ["u2"] });
    await relive(room, id!, { by: "Bob", userId: "u2" });
    vi.advanceTimersByTime(MIN_TRACKS * 200_000 + 1_000); // they all play out
    const replayed = db.prepare("SELECT added_by, outcome FROM plays WHERE replayed = 1").all();
    expect(replayed).toHaveLength(MIN_TRACKS);
    expect(replayed.every((r) => r["added_by"] === "u1")).toBe(true);
    const stats = serverStats("g1", "all", NOW + HOUR);
    expect(stats.topDjs).toEqual([{ userId: "u1", plays: MIN_TRACKS, finishRate: 1 }]);
    expect(stats.plays).toBe(2 * MIN_TRACKS);
    expect(personalStats("g1", "u1", "all", NOW + HOUR).queued).toBe(MIN_TRACKS);
  });

  it("refuses sessions that aren't offered", async () => {
    session(60, MIN_TRACKS);
    expect(await relive(room, 1, {})).toBe("That session isn't available to replay.");
    expect(await relive(room, 999, {})).toBe("That session isn't available to replay.");
  });

  it("re-queueing a replayed track from history makes it a plain track", async () => {
    const [id] = session(2 * 24 * 60);
    await relive(room, id!, { by: "Bob", userId: "u2" });
    applyControl(room, { kind: "skip" }, { by: "Bob", userId: "u2" });
    applyControl(room, { kind: "enqueue", tracks: [room.history.at(-1)!] }, { by: "Bob", userId: "u2" });
    const requeued = room.queue.at(-1)!;
    expect(requeued).not.toHaveProperty("replay");
    expect(requeued.addedBy).toEqual({ userId: "u2", name: "Bob" });
  });
});

describe("undoing a replay", () => {
  it("puts back what played, where it was, and the queue", async () => {
    const [id] = session(2 * 24 * 60);
    applyControl(room, { kind: "enqueue", tracks: [track("now", 300), track("q1")] }, { by: "Bob", userId: "u2" });
    vi.advanceTimersByTime(40_000);
    await relive(room, id!, { by: "Bob", userId: "u2" });
    vi.advanceTimersByTime(5_000);
    expect(unrelive(room, { by: "Bob", userId: "u2" })).toMatchObject({ kind: "unrelive", count: 2 });
    expect(room.current?.videoId).toBe("now");
    expect((Date.now() - room.current!.startedAtServerMs) / 1000).toBeCloseTo(40, 0);
    expect(room.queue.map((t) => t.videoId)).toEqual(["q1"]);
    expect(unrelive(room, {})).toBe("Too late to undo the replay.");
  });

  it("stops playback when nothing played before", async () => {
    const [id] = session(2 * 24 * 60);
    await relive(room, id!, {});
    unrelive(room, {});
    expect(room.current).toBeUndefined();
    expect(room.queue).toEqual([]);
  });

  it("expires", async () => {
    const [id] = session(2 * 24 * 60);
    applyControl(room, { kind: "enqueue", tracks: [track("now", 900)] }, {});
    await relive(room, id!, {});
    room.current!.durationSec = 0; // keep it from advancing meanwhile
    vi.advanceTimersByTime(RELIVE_UNDO_MS + 1);
    expect(unrelive(room, {})).toBe("Too late to undo the replay.");
  });
});

describe("/relive labels", () => {
  it("says how long ago", () => {
    expect(ago(NOW - 5 * HOUR, NOW)).toBe("5 h ago");
    expect(ago(NOW - 30 * HOUR, NOW)).toBe("yesterday");
    expect(ago(NOW - 3 * 24 * HOUR, NOW)).toBe("3 days ago");
    expect(ago(NOW - 15 * 24 * HOUR, NOW)).toBe("2 weeks ago");
    expect(ago(NOW - 100 * 24 * HOUR, NOW)).toBe("3 months ago");
    expect(ago(NOW - 400 * 24 * HOUR, NOW)).toBe("a year ago");
    expect(span(45 * MIN)).toBe("45 min");
    expect(span(170 * MIN)).toBe("2 h 50");
    expect(span(180 * MIN)).toBe("3 h");
  });

  it("names a session for the autocomplete, within Discord's limit", () => {
    const s = {
      id: 7,
      startMs: NOW - 3 * 24 * HOUR,
      endMs: NOW - 3 * 24 * HOUR + 170 * MIN,
      tracks: 34,
      playedSec: 0,
      opener: "x".repeat(200),
      people: [],
      peopleCount: 0,
    };
    const name = choiceName(s, NOW);
    expect(name.startsWith("3 days ago · 34 tracks · 2 h 50 · opened with xxx")).toBe(true);
    expect(name).toHaveLength(100);
    expect(sessionChoices([s], "", NOW)).toEqual([{ name, value: "7" }]);
    expect(sessionChoices([s], "nope", NOW)).toEqual([]);
  });
});
