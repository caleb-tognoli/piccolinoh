import { describe as group, expect, it } from "vitest";
import { queueStarts, startsIn } from "../web/src/lib/eta.js";

const room = (over: Partial<Parameters<typeof queueStarts>[0]> = {}) => ({
  current: { durationSec: 222, startedAtServerMs: 0 },
  queue: [{ durationSec: 10, startSec: 4 }, { durationSec: 10 }, { durationSec: 10 }],
  autoplay: true,
  ...over,
});

group("queueStarts", () => {
  it("counts from the rest of the current track, minus skipped intros", () => {
    expect(queueStarts(room(), 22_000)).toEqual([200, 206, 216]);
  });

  it("never counts back past now", () => {
    expect(queueStarts(room(), 500_000)?.[0]).toBe(0);
  });

  it("is unknown with nothing playing, paused or autoplay off", () => {
    expect(queueStarts(room({ current: undefined }), 0)).toBeUndefined();
    expect(queueStarts(room({ autoplay: false }), 0)).toBeUndefined();
    expect(queueStarts(room({ current: { durationSec: 222, startedAtServerMs: 0, pausedAtPositionSec: 3 } }), 0)).toBeUndefined();
  });
});

group("startsIn", () => {
  it("reads in minutes, then hours", () => {
    expect(startsIn(20)).toBe("in under a min");
    expect(startsIn(840)).toBe("in 14 min");
    expect(startsIn(3600)).toBe("in 1 h");
    expect(startsIn(4500)).toBe("in 1 h 15 min");
  });
});
