import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lineText, merges, stack } from "../src/bot/lines.js";
import { applyControl } from "../src/watchtogether/control.js";
import { browserJoined, IDLE_PAUSE_MS, stopIdle, watchIdle } from "../src/watchtogether/idle.js";
import { type LastAction, onAction, createSession, type Session } from "../src/watchtogether/session.js";
import { track } from "./helpers.js";

let session: Session;
let actions: LastAction[];
let stopListening: () => void;

const browser = {} as WebSocket;
const join = () => {
  session.clients.add(browser);
  browserJoined(session);
};
const leave = () => {
  session.clients.delete(browser);
  watchIdle(session);
};
const paused = () => session.current?.pausedAtPositionSec != null;

beforeEach(() => {
  vi.useFakeTimers();
  session = createSession("g");
  actions = [];
  stopListening = onAction((s, action) => {
    if (s === session) actions.push(action);
  });
});

afterEach(() => {
  stopListening();
  clearTimeout(session.advanceTimer);
  vi.useRealTimers();
});

describe("idle pause", () => {
  it("pauses a track that plays to an empty room for the grace period", () => {
    join();
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] });
    leave();
    vi.advanceTimersByTime(IDLE_PAUSE_MS - 1);
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(paused()).toBe(true);
    expect(actions.at(-1)).toEqual({ kind: "idlePause" });
  });

  it("a browser back within the grace period keeps it playing", () => {
    join();
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] });
    leave();
    vi.advanceTimersByTime(IDLE_PAUSE_MS - 1000);
    join();
    vi.advanceTimersByTime(IDLE_PAUSE_MS * 2);
    expect(paused()).toBe(false);
    expect(actions.map((a) => a.kind)).toEqual(["enqueue"]);
  });

  it("also pauses a track started from Discord with nobody on the site", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] }, { by: "Bob" });
    vi.advanceTimersByTime(IDLE_PAUSE_MS);
    expect(paused()).toBe(true);
  });

  it("resumes the automatic pause when someone comes back", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] });
    vi.advanceTimersByTime(IDLE_PAUSE_MS);
    join();
    expect(paused()).toBe(false);
    expect(actions.at(-1)).toEqual({ kind: "idleResume" });
  });

  it("never resumes a pause someone made, or one someone touched since", () => {
    join();
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] });
    applyControl(session, { kind: "pause" }, { by: "Bob" });
    leave();
    vi.advanceTimersByTime(IDLE_PAUSE_MS);
    join();
    expect(paused()).toBe(true);

    applyControl(session, { kind: "play" }, { by: "Bob" });
    leave();
    vi.advanceTimersByTime(IDLE_PAUSE_MS);
    applyControl(session, { kind: "seek", toSec: 30 }, { by: "Bob" });
    join();
    expect(paused()).toBe(true);
  });

  it("leaves a closed room alone, even with a pause already pending", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] });
    stopIdle(session);
    watchIdle(session);
    vi.advanceTimersByTime(IDLE_PAUSE_MS * 2);
    expect(paused()).toBe(false);
  });

  it("leaves paused and empty rooms alone", () => {
    applyControl(session, { kind: "enqueue", tracks: [track("a", 600)] });
    applyControl(session, { kind: "pause" });
    vi.advanceTimersByTime(IDLE_PAUSE_MS * 2);
    expect(actions.map((a) => a.kind)).toEqual(["enqueue", "pause"]);
  });
});

describe("idle log lines", () => {
  it("read as automatic events and merge into one line", () => {
    const pause = stack({ kind: "idlePause" });
    expect(lineText(pause.action, pause.titles)).toBe("-# Paused · nobody's watching");
    expect(merges(pause, { kind: "idleResume" })).toBe(true);
    expect(merges(pause, { kind: "play", by: "Bob" })).toBe(false);
    expect(lineText({ kind: "idleResume" }, [])).toBe("-# Resumed · someone's back");
  });
});
