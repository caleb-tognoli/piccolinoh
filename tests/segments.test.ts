import { afterEach, describe, expect, it, vi } from "vitest";
import { SKIP_TAIL_SEC, segmentAt, skippableAt } from "../web/src/lib/segments.js";
import { applyControl } from "../src/watchtogether/control.js";
import { ensureSegments, setSegmentSource } from "../src/watchtogether/segments.js";
import { createSession, onSessionChange, plainTrack, type Segment } from "../src/watchtogether/session.js";
import { advance, derivePosition } from "../src/watchtogether/timeline.js";
import { track } from "./helpers.js";

const SEGMENTS: Segment[] = [
  { kind: "intro", startSec: 0, endSec: 20 },
  { kind: "sponsor", startSec: 60, endSec: 90 },
  { kind: "outro", startSec: 280, endSec: 300 },
];

/** Lets pending lookups settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A session playing "a" (300 s, SEGMENTS) at `atSec`, with "b" queued after it. */
function playingAt(atSec: number) {
  const session = createSession("g");
  session.queue.push(track("a", 300), track("b", 300));
  advance(session);
  session.current!.startedAtServerMs = Date.now() - atSec * 1000;
  session.current!.segments = SEGMENTS;
  return session;
}

afterEach(() => {
  setSegmentSource(undefined);
  vi.useRealTimers();
});

describe("ensureSegments", () => {
  it("gives the track that starts its segments and tells the room", async () => {
    const source = vi.fn(async () => SEGMENTS);
    setSegmentSource(source);
    const session = createSession("g");
    session.queue.push(track("a", 300));
    const changes = vi.fn();
    const off = onSessionChange(changes);
    advance(session);
    await settle();
    off();
    expect(source).toHaveBeenCalledWith("a");
    expect(session.current?.segments).toEqual(SEGMENTS);
    expect(changes).toHaveBeenCalledWith(session);
  });

  it("looks a restored track up when a browser opens the room, once per video", async () => {
    const source = vi.fn(async () => SEGMENTS);
    setSegmentSource(source);
    const session = createSession("g");
    session.current = { ...track("a", 300), startedAtServerMs: Date.now() };
    ensureSegments(session);
    await settle();
    ensureSegments(session);
    expect(session.current.segments).toEqual(SEGMENTS);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("leaves a video without segments, and other sources, alone", async () => {
    const source = vi.fn(async () => []);
    setSegmentSource(source);
    const session = createSession("g");
    session.queue.push(track("a", 300), track("sc:artist/song", 300));
    advance(session);
    await settle();
    expect(session.current?.segments).toBeUndefined();
    advance(session);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("aren't kept on history or queue entries", () => {
    expect(plainTrack(playingAt(5).current!)).not.toHaveProperty("segments");
  });
});

describe("skipSegment", () => {
  it("jumps the room to the segment's end and reports it", () => {
    const session = playingAt(65);
    const epoch = session.epoch;
    expect(applyControl(session, { kind: "skipSegment", startSec: 60 }, { by: "Bob" })).toEqual({
      kind: "skipSegment",
      title: "title a",
      segment: "sponsor",
      by: "Bob",
    });
    expect(derivePosition(session)).toBeCloseTo(90, 1);
    expect(session.epoch).toBe(epoch + 1);
  });

  it("allows a click a moment before the segment, from a browser clock slightly ahead", () => {
    const session = playingAt(59.5);
    expect(applyControl(session, { kind: "skipSegment", startSec: 60 })).toBeDefined();
    expect(derivePosition(session)).toBeCloseTo(90, 1);
  });

  it("ignores a stale click: outside the segment, or no such segment", () => {
    const session = playingAt(95);
    expect(applyControl(session, { kind: "skipSegment", startSec: 60 })).toBeUndefined();
    expect(applyControl(session, { kind: "skipSegment", startSec: 61 })).toBeUndefined();
    expect(applyControl(playingAt(30), { kind: "skipSegment", startSec: 60 })).toBeUndefined();
    expect(derivePosition(session)).toBeCloseTo(95, 1);
  });

  it("keeps a paused room paused, at the segment's end", () => {
    const session = playingAt(10);
    applyControl(session, { kind: "pause" });
    applyControl(session, { kind: "skipSegment", startSec: 0 });
    expect(session.current?.pausedAtPositionSec).toBe(20);
  });

  it("finishes the track when the segment runs to its end", () => {
    vi.useFakeTimers();
    const session = playingAt(285);
    applyControl(session, { kind: "skipSegment", startSec: 280 });
    vi.advanceTimersByTime(1);
    expect(session.current?.videoId).toBe("b");
    expect(session.history.at(-1)?.end).toEqual({ how: "finished" });
  });
});

describe("the site's skip button", () => {
  it("offers the segment playing, until just before its end", () => {
    expect(segmentAt(SEGMENTS, 70)?.kind).toBe("sponsor");
    expect(segmentAt(SEGMENTS, 90)).toBeUndefined();
    expect(skippableAt(SEGMENTS, 0)?.kind).toBe("intro");
    expect(skippableAt(SEGMENTS, 20 - SKIP_TAIL_SEC - 0.1)?.kind).toBe("intro");
    expect(skippableAt(SEGMENTS, 20 - SKIP_TAIL_SEC + 0.1)).toBeUndefined();
    expect(skippableAt(SEGMENTS, 40)).toBeUndefined();
    expect(skippableAt(undefined, 10)).toBeUndefined();
  });
});
