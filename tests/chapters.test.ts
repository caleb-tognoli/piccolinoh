import { afterEach, describe, expect, it, vi } from "vitest";
import { chapterIndexAt, chapterJump } from "../web/src/lib/chapters.js";
import { CHAPTER_CACHE_SIZE, ensureChapters, setChapterSource } from "../src/watchtogether/chapters.js";
import { applyControl } from "../src/watchtogether/control.js";
import { type Chapter, createSession, onSessionChange } from "../src/watchtogether/session.js";
import { advance } from "../src/watchtogether/timeline.js";
import { track } from "./helpers.js";

const CHAPTERS: Chapter[] = [
  { title: "One", startSec: 0 },
  { title: "Two", startSec: 60 },
  { title: "Three", startSec: 120 },
];

/** Lets pending lookups settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

function playing(...ids: string[]) {
  const session = createSession("g");
  session.queue.push(...ids.map((id) => track(id, 300)));
  return session;
}

afterEach(() => setChapterSource(undefined));

describe("ensureChapters", () => {
  it("gives the track that starts its chapters and tells the room", async () => {
    const source = vi.fn(async () => CHAPTERS);
    setChapterSource(source);
    const session = playing("a");
    const changes = vi.fn();
    const off = onSessionChange(changes);
    advance(session);
    await settle();
    off();
    expect(source).toHaveBeenCalledWith("a");
    expect(session.current?.chapters).toEqual(CHAPTERS);
    expect(changes).toHaveBeenCalledWith(session);
  });

  it("drops a lookup that lands after its track stopped playing", async () => {
    let resolve!: (c: Chapter[]) => void;
    setChapterSource((id) => (id === "a" ? new Promise((r) => (resolve = r)) : Promise.resolve([])));
    const session = playing("a", "b");
    advance(session);
    const first = session.current!;
    advance(session);
    resolve(CHAPTERS);
    await settle();
    expect(first.chapters).toBeUndefined();
    expect(session.current?.videoId).toBe("b");
    expect(session.current?.chapters).toBeUndefined();
  });

  it("looks each video up once and gives a replay its chapters right away", async () => {
    const source = vi.fn(async () => CHAPTERS);
    setChapterSource(source);
    const session = playing("a", "a");
    advance(session);
    await settle();
    ensureChapters(session);
    advance(session);
    expect(session.current?.chapters).toEqual(CHAPTERS);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("leaves a track without chapters when the lookup fails, and tries again next play", async () => {
    const source = vi.fn().mockRejectedValueOnce(new Error("bot check")).mockResolvedValue(CHAPTERS);
    setChapterSource(source);
    const session = playing("a", "a");
    advance(session);
    await settle();
    expect(session.current?.chapters).toBeUndefined();
    advance(session);
    await settle();
    expect(session.current?.chapters).toEqual(CHAPTERS);
    expect(source).toHaveBeenCalledTimes(2);
  });

  it("forgets the oldest videos past the cache size", async () => {
    const source = vi.fn(async () => CHAPTERS);
    setChapterSource(source);
    const ids = Array.from({ length: CHAPTER_CACHE_SIZE + 1 }, (_, i) => `v${i}`);
    const session = playing(...ids, "v0");
    for (let i = 0; i <= ids.length; i++) advance(session);
    await settle();
    expect(source).toHaveBeenCalledTimes(CHAPTER_CACHE_SIZE + 2);
  });

  it("does nothing without a chapter source", () => {
    const session = playing("a");
    advance(session);
    expect(session.current?.chapters).toBeUndefined();
  });

  it("keeps chapters out of history and the queue", async () => {
    setChapterSource(async () => CHAPTERS);
    const session = playing("a", "b");
    advance(session);
    await settle();
    expect(session.current?.chapters).toBeDefined();
    applyControl(session, { kind: "skip" });
    expect(session.history).toEqual([{ ...track("a", 300), endedAtMs: expect.any(Number), end: { how: "skipped" } }]);
  });
});

describe("chapterIndexAt", () => {
  it("finds the chapter playing at a time", () => {
    expect(chapterIndexAt(CHAPTERS, 0)).toBe(0);
    expect(chapterIndexAt(CHAPTERS, 59.9)).toBe(0);
    expect(chapterIndexAt(CHAPTERS, 60)).toBe(1);
    expect(chapterIndexAt(CHAPTERS, 1_000)).toBe(2);
  });
});

describe("chapterJump", () => {
  it("goes to the next chapter's start, and nowhere from the last", () => {
    expect(chapterJump(CHAPTERS, 10, 1)).toEqual({ index: 1, sec: 60 });
    expect(chapterJump(CHAPTERS, 130, 1)).toBeNull();
  });

  it("goes back to the current chapter's start, or the previous one when just past it", () => {
    expect(chapterJump(CHAPTERS, 75, -1)).toEqual({ index: 1, sec: 60 });
    expect(chapterJump(CHAPTERS, 61, -1)).toEqual({ index: 0, sec: 0 });
    expect(chapterJump(CHAPTERS, 1, -1)).toEqual({ index: 0, sec: 0 });
  });
});
