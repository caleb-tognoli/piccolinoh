import type { DatabaseSync } from "node:sqlite";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queueEtas, totalDuration } from "../src/bot/views.js";
import { formatTotal } from "../web/src/lib/format.js";
import { openDatabase } from "../src/db.js";
import { applyControl, learnLength } from "../src/watchtogether/control.js";
import { info } from "../src/watchtogether/media.js";
import { addTracks, getPlaylist } from "../src/watchtogether/playlists.js";
import { closeStore, getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import type { Session } from "../src/watchtogether/session.js";
import { track } from "./helpers.js";

let db: DatabaseSync;
let session: Session;

beforeEach(() => {
  vi.useFakeTimers();
  db = openDatabase(":memory:");
  openStore(db);
  session = getOrCreateRoom("g", "c1", "music");
  // Someone is watching, so the room doesn't pause itself for being empty.
  session.clients.add({ readyState: 1, send: () => {} } as unknown as WebSocket);
});

afterEach(() => {
  closeStore();
  resetStore();
  db.close();
  vi.useRealTimers();
});

describe("tracks whose length isn't known", () => {
  it("never advance on their own until a browser reports the length", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("sc:1", 0), track("sc:2", 0), track("yt000000001", 30)] });
    expect(session.current?.videoId).toBe("sc:1");
    vi.advanceTimersByTime(3_600_000);
    expect(session.current?.videoId).toBe("sc:1");

    vi.setSystemTime(session.current!.startedAtServerMs + 10_000);
    expect(learnLength(session, "sc:1", 25)).toBe(true);
    expect(session.current?.durationSec).toBe(25);
    // 10 s in, 15 s left.
    vi.advanceTimersByTime(14_000);
    expect(session.current?.videoId).toBe("sc:1");
    vi.advanceTimersByTime(1_500);
    expect(session.current?.videoId).toBe("sc:2");
  });

  it("take only the first sane report for the playing track", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("sc:1", 0), track("sc:2", 0)] });
    expect(learnLength(session, "sc:2", 30)).toBe(false); // not playing
    expect(learnLength(session, "sc:1", 0.2)).toBe(false);
    expect(learnLength(session, "sc:1", 2 * 24 * 3600)).toBe(false);
    expect(learnLength(session, "sc:1", Number.NaN)).toBe(false);
    expect(learnLength(session, "sc:1", 200)).toBe(true);
    expect(learnLength(session, "sc:1", 300)).toBe(false);
    expect(session.current?.durationSec).toBe(200);
  });

  it("never take a reported length for YouTube", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("yt000000001", 0)] });
    expect(learnLength(session, "yt000000001", 30)).toBe(false);
  });

  it("pass the learned length to queued copies, playlists, the play log and later queues", () => {
    addTracks("g", "mix", [track("sc:1", 0), track("sc:9", 0)], "u1");
    applyControl(session, { kind: "enqueue", tracks: [track("sc:1", 0), track("sc:1", 0)] });
    learnLength(session, "sc:1", 42);
    expect(session.queue[0]?.durationSec).toBe(42);
    const mix = getPlaylist(1)!;
    expect(mix.tracks.map((t) => t.durationSec)).toEqual([42, 0]);
    const play = db.prepare("SELECT duration_sec FROM plays WHERE video_id = 'sc:1'").get() as { duration_sec: number };
    expect(play.duration_sec).toBe(42);
    expect(info("sc:1")?.durationSec).toBe(42);
    // Queued again later from somewhere that still says 0: the room knows better.
    applyControl(session, { kind: "enqueue", tracks: [track("sc:1", 0)] });
    expect(session.queue.at(-1)?.durationSec).toBe(42);
  });

  it("can be sought anywhere, and stop queue time estimates past them", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("yt000000001", 60), track("sc:1", 0), track("yt000000002", 60)] });
    expect(queueEtas(session)?.map((s) => (s === undefined ? s : Math.round(s)))).toEqual([60, undefined]);
    applyControl(session, { kind: "skip" });
    applyControl(session, { kind: "seek", toSec: 500 });
    expect(Math.round((Date.now() - session.current!.startedAtServerMs) / 1000)).toBe(500);
    expect(queueEtas(session)).toBeUndefined();
  });
});

describe("total lengths with unknown tracks", () => {
  it("add a + when some are known, and show a dash when none are", () => {
    for (const total of [totalDuration, formatTotal]) {
      expect(total([{ durationSec: 60 }, { durationSec: 30 }])).toBe("1:30");
      expect(total([{ durationSec: 60 }, { durationSec: 0 }])).toBe("1:00+");
      expect(total([{ durationSec: 0 }])).toBe("–:––");
    }
  });
});
