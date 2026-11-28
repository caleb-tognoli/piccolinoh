import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/db.js";
import { applyControl, setAutoplay } from "../src/watchtogether/control.js";
import {
  closeRoom,
  closeStore,
  forgetGuild,
  getOrCreateRoom,
  getSession,
  openStore,
  renameRoom,
  resetStore,
  SAVE_DELAY_MS,
  sessionsForGuild,
} from "../src/watchtogether/store.js";
import { derivePosition } from "../src/watchtogether/timeline.js";
import { track } from "./helpers.js";

beforeEach(() => {
  resetStore();
});

describe("getOrCreateRoom", () => {
  it("creates a fresh session when none exists for the channel", () => {
    const session = getOrCreateRoom("g1", "g1-ch");
    expect(session.guildId).toBe("g1");
    expect(session.channelId).toBe("g1-ch");
    expect(getSession(session.id)).toBe(session);
  });

  it("returns the same session on subsequent calls for the same channel", () => {
    const first = getOrCreateRoom("g1", "g1-ch");
    const second = getOrCreateRoom("g1", "g1-ch");
    expect(second).toBe(first);
    expect(second.id).toBe(first.id);
  });

  it("creates independent sessions per guild", () => {
    const a = getOrCreateRoom("g1", "g1-ch");
    const b = getOrCreateRoom("g2", "g2-ch");
    expect(a.id).not.toBe(b.id);
    expect(a.guildId).toBe("g1");
    expect(b.guildId).toBe("g2");
  });

  it("gives each channel of a guild its own room", () => {
    const a = getOrCreateRoom("g1", "c1", "movies");
    const b = getOrCreateRoom("g1", "c2", "music");
    expect(a).not.toBe(b);
    expect(getOrCreateRoom("g1", "c1")).toBe(a);
    expect(sessionsForGuild("g1")).toEqual([a, b]);
    expect(sessionsForGuild("g2")).toEqual([]);
  });

  it("keeps the channel name current", () => {
    const session = getOrCreateRoom("g1", "c1", "movies");
    expect(session.channelName).toBe("movies");
    getOrCreateRoom("g1", "c1", "films");
    expect(session.channelName).toBe("films");
    renameRoom("c1", "cinema");
    expect(session.channelName).toBe("cinema");
  });

  it("closes a deleted channel's room and starts a fresh one if the id comes back", () => {
    const session = getOrCreateRoom("g1", "c1");
    const other = getOrCreateRoom("g1", "c2");
    const ws = { close: vi.fn() };
    session.clients.add(ws as never);
    expect(closeRoom("c1")).toBe(session);
    expect(ws.close).toHaveBeenCalledWith(1000, "channel deleted");
    expect(getSession(session.id)).toBeUndefined();
    expect(sessionsForGuild("g1")).toEqual([other]);
    expect(closeRoom("c1")).toBeUndefined();
  });
});

describe("persistence", () => {
  let db: DatabaseSync;

  /** Saves everything and loads it back, as a restart would. */
  function restart(): void {
    closeStore();
    openStore(db);
  }

  function savedState(roomId: string): unknown {
    const row = db.prepare("SELECT state FROM room_state WHERE room_id = ?").get(roomId) as { state: string } | undefined;
    return row && JSON.parse(row.state);
  }

  beforeEach(() => {
    db = openDatabase(":memory:");
    openStore(db);
  });

  afterEach(() => {
    vi.useRealTimers();
    resetStore();
    db.close();
  });

  it("keeps a guild's room id across restarts", () => {
    const { id } = getOrCreateRoom("g1", "g1-ch");
    restart();
    const session = getOrCreateRoom("g1", "g1-ch");
    expect(session.id).toBe(id);
    expect(getSession(id)).toBe(session);
  });

  it("restores the queue, history and autoplay, paused where playback was", () => {
    vi.useFakeTimers();
    const before = getOrCreateRoom("g1", "g1-ch");
    applyControl(before, { kind: "enqueue", tracks: [track("a", 100), track("b"), track("c")] });
    applyControl(before, { kind: "skip" }); // a → history, b plays
    setAutoplay(before, false);
    vi.advanceTimersByTime(4_000);
    const epoch = before.epoch;

    restart();

    const after = getOrCreateRoom("g1", "g1-ch");
    expect(after).not.toBe(before);
    expect(after.history).toEqual([{ ...track("a", 100), endedAtMs: expect.any(Number), end: { how: "skipped" } }]);
    expect(after.current?.videoId).toBe("b");
    expect(after.current?.pausedAtPositionSec).toBeCloseTo(4, 1);
    expect(derivePosition(after)).toBeCloseTo(4, 1);
    expect(after.queue.map((t) => t.videoId)).toEqual(["c"]);
    expect(after.autoplay).toBe(false);
    expect(after.epoch).toBe(epoch + 1);
    expect(after.advanceTimer).toBeUndefined();
  });

  it("doesn't save segments", () => {
    vi.useFakeTimers();
    const session = getOrCreateRoom("g1", "g1-ch");
    applyControl(session, { kind: "enqueue", tracks: [track("a", 100)] });
    session.current!.segments = [{ kind: "intro", startSec: 0, endSec: 10 }];
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(JSON.stringify(savedState(session.id))).not.toContain("segments");
    restart();
    expect(getOrCreateRoom("g1", "g1-ch").current?.segments).toBeUndefined();
  });

  it("doesn't save chapters", () => {
    vi.useFakeTimers();
    const session = getOrCreateRoom("g1", "g1-ch");
    applyControl(session, { kind: "enqueue", tracks: [track("a", 100)] });
    session.current!.chapters = [
      { title: "One", startSec: 0 },
      { title: "Two", startSec: 50 },
    ];
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(JSON.stringify(savedState(session.id))).not.toContain("chapters");
    restart();
    expect(getOrCreateRoom("g1", "g1-ch").current?.chapters).toBeUndefined();
  });

  it("writes changes shortly after they happen, once per burst", () => {
    vi.useFakeTimers();
    const session = getOrCreateRoom("g1", "g1-ch");
    applyControl(session, { kind: "enqueue", tracks: [track("a")] });
    applyControl(session, { kind: "enqueue", tracks: [track("b")] });
    expect(savedState(session.id)).toBeUndefined();

    vi.advanceTimersByTime(SAVE_DELAY_MS);
    expect(savedState(session.id)).toMatchObject({ current: { videoId: "a" }, queue: [{ videoId: "b" }] });
  });

  it("starts a room empty when its saved state is unreadable", () => {
    const { id } = getOrCreateRoom("g1", "g1-ch");
    restart();
    db.prepare("UPDATE room_state SET state = ? WHERE room_id = ?").run('{"queue": 5}', id);
    resetStore();
    openStore(db);

    const session = getOrCreateRoom("g1", "g1-ch");
    expect(session.id).toBe(id);
    expect(session.queue).toEqual([]);
  });

  it("keeps each channel's room and name across restarts", () => {
    const a = getOrCreateRoom("g1", "c1", "movies");
    const b = getOrCreateRoom("g1", "c2", "music");
    renameRoom("c2", "tunes");
    restart();
    expect(getOrCreateRoom("g1", "c1").id).toBe(a.id);
    const after = getOrCreateRoom("g1", "c2");
    expect(after.id).toBe(b.id);
    expect(after.channelName).toBe("tunes");
  });

  it("hands the guild's room from before rooms per channel to the first channel that uses the bot", () => {
    vi.useFakeTimers();
    // A room saved by an older build: no channel.
    db.prepare("INSERT INTO rooms (id, guild_id, created_at) VALUES ('old', 'g1', 0)").run();
    db.prepare("INSERT INTO room_state (room_id, state, updated_at) VALUES ('old', ?, 0)").run(
      JSON.stringify({ epoch: 3, autoplay: true, queue: [track("q")], history: [] }),
    );
    restart();

    const first = getOrCreateRoom("g1", "c1", "movies");
    expect(first.id).toBe("old");
    expect(first.queue.map((t) => t.videoId)).toEqual(["q"]);
    const second = getOrCreateRoom("g1", "c2");
    expect(second.id).not.toBe("old");
    expect(second.queue).toEqual([]);

    restart();
    expect(getOrCreateRoom("g1", "c1").id).toBe("old");
    expect(db.prepare("SELECT channel_id, channel_name FROM rooms WHERE id = 'old'").get()).toEqual({
      channel_id: "c1",
      channel_name: "movies",
    });
  });

  it("keeps a closed room's row (and so its stats) but never loads it again", () => {
    const { id } = getOrCreateRoom("g1", "c1");
    applyControl(getSession(id)!, { kind: "enqueue", tracks: [track("a")] });
    closeRoom("c1");
    restart();
    expect(getSession(id)).toBeUndefined();
    expect(db.prepare("SELECT closed_at IS NOT NULL AS closed FROM rooms WHERE id = ?").get(id)).toEqual({ closed: 1 });
    expect(savedState(id)).toBeUndefined();
    expect(getOrCreateRoom("g1", "c1").id).not.toBe(id);
  });

  it("deletes a guild's rooms when the bot leaves it", () => {
    const { id } = getOrCreateRoom("g1", "g1-ch");
    const { id: second } = getOrCreateRoom("g1", "g1-other");
    getOrCreateRoom("g2", "g2-ch");
    forgetGuild("g1");
    expect(getSession(id)).toBeUndefined();
    expect(getSession(second)).toBeUndefined();

    restart();
    expect(getOrCreateRoom("g1", "g1-ch").id).not.toBe(id);
    const rooms = db.prepare("SELECT guild_id FROM rooms ORDER BY guild_id").all() as { guild_id: string }[];
    expect(rooms.map((r) => r.guild_id)).toEqual(["g1", "g2"]);
  });
});

describe("openDatabase", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "piccolinoh-db-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates its folder and keeps rooms in the file", () => {
    const file = path.join(dir, "nested", "piccolinoh.db");
    let db = openDatabase(file);
    openStore(db);
    const { id } = getOrCreateRoom("g1", "g1-ch");
    closeStore();
    db.close();

    db = openDatabase(file);
    openStore(db);
    expect(getOrCreateRoom("g1", "g1-ch").id).toBe(id);
    resetStore();
    db.close();
  });

  it("refuses a database from a newer build", () => {
    const file = path.join(dir, "piccolinoh.db");
    const db = openDatabase(file);
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(() => openDatabase(file)).toThrow(/newer than this build/);
  });
});
