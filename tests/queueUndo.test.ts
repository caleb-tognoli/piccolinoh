import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyControl } from "../src/watchtogether/control.js";
import { QUEUE_UNDO_MS, undoQueue } from "../src/watchtogether/queueUndo.js";
import { createSession, onAction, type LastAction, type Session } from "../src/watchtogether/session.js";
import { track } from "./helpers.js";

let session: Session;
const ids = () => session.queue.map((t) => t.videoId);

beforeEach(() => {
  session = createSession("g");
  // a plays; b..f are queued.
  applyControl(session, { kind: "enqueue", tracks: ["a", "b", "c", "d", "e", "f"].map((id) => track(id)) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("undoing a clear", () => {
  it("puts the cleared tracks back ahead of anything queued since", () => {
    applyControl(session, { kind: "clear" });
    applyControl(session, { kind: "enqueue", tracks: [track("x")] });
    expect(undoQueue(session, session.queueUndo!.id)).toBe(true);
    expect(ids()).toEqual(["b", "c", "d", "e", "f", "x"]);
  });

  it("works once, and reports it to the action log", () => {
    const seen: LastAction[] = [];
    const off = onAction((_s, a) => seen.push(a));
    applyControl(session, { kind: "clear" });
    const { id } = session.queueUndo!;
    expect(undoQueue(session, id, { by: "Alice" })).toBe(true);
    expect(undoQueue(session, id)).toBe(false);
    expect(ids()).toHaveLength(5);
    expect(seen.at(-1)).toEqual({ kind: "undo", undid: "clear", count: 5, by: "Alice" });
    off();
  });

  it("is too late after the window", () => {
    vi.useFakeTimers();
    applyControl(session, { kind: "clear" });
    vi.advanceTimersByTime(QUEUE_UNDO_MS + 1);
    expect(undoQueue(session, session.queueUndo!.id)).toBe(false);
    expect(ids()).toEqual([]);
  });

  it("only takes back the latest shuffle or clear", () => {
    applyControl(session, { kind: "shuffle" });
    const shuffled = session.queueUndo!.id;
    applyControl(session, { kind: "clear" });
    expect(undoQueue(session, shuffled)).toBe(false);
    expect(ids()).toEqual([]);
  });
});

describe("undoing a shuffle", () => {
  it("restores the old order", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    applyControl(session, { kind: "shuffle" });
    expect(ids()).not.toEqual(["b", "c", "d", "e", "f"]);
    expect(undoQueue(session, session.queueUndo!.id)).toBe(true);
    expect(ids()).toEqual(["b", "c", "d", "e", "f"]);
  });

  it("keeps changes made since: played and removed tracks stay gone, new ones go last", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    applyControl(session, { kind: "shuffle" });
    applyControl(session, { kind: "skip" }); // the new head starts playing
    applyControl(session, { kind: "remove", index: session.queue.findIndex((t) => t.videoId === "d") });
    applyControl(session, { kind: "enqueue", tracks: [track("x")], next: true });
    const left = ids().filter((id) => id !== "x");
    expect(undoQueue(session, session.queueUndo!.id)).toBe(true);
    expect(ids()).toEqual([...["b", "c", "e", "f"].filter((id) => left.includes(id)), "x"]);
  });

  it("keeps duplicates of the same video in their old places", () => {
    applyControl(session, { kind: "clear" });
    applyControl(session, { kind: "enqueue", tracks: ["p", "q", "p", "r"].map((id) => track(id)) });
    vi.spyOn(Math, "random").mockReturnValue(0);
    applyControl(session, { kind: "shuffle" });
    expect(undoQueue(session, session.queueUndo!.id)).toBe(true);
    expect(ids()).toEqual(["p", "q", "p", "r"]);
  });
});
