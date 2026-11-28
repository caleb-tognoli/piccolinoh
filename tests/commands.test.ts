import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { commands, seek } from "../src/bot/commands.js";
import { openDatabase } from "../src/db.js";
import { createSession, type Session } from "../src/watchtogether/session.js";
import { getOrCreateRoom, openStore, resetStore } from "../src/watchtogether/store.js";
import { track } from "./helpers.js";

describe("/seek", () => {
  it("explains what's wrong instead of seeking", () => {
    const session = createSession("g");
    expect(seek(session, "1:00", {})).toBe("Nothing playing to seek in.");
    session.current = { ...track("a", 120), startedAtServerMs: Date.now(), pausedAtPositionSec: 10 };
    expect(seek(session, "soon", {})).toMatch(/^Use a time like/);
    expect(seek(session, "3:00", {})).toBe("That's past the end (2:00).");
  });

  it("jumps to absolute and relative times", () => {
    const session = createSession("g");
    session.current = { ...track("a", 120), startedAtServerMs: Date.now(), pausedAtPositionSec: 10 };
    expect(seek(session, "+30", { by: "Bob" })).toEqual({ kind: "seek", title: "title a", toSec: 40, by: "Bob" });
    expect(session.current.pausedAtPositionSec).toBe(40);
    seek(session, "1:23", {});
    expect(session.current.pausedAtPositionSec).toBe(83);
  });
});

describe("/throwback", () => {
  const DAY = 86_400_000;
  let db: DatabaseSync | undefined;

  afterEach(() => {
    resetStore();
    db?.close();
    db = undefined;
  });

  function room(): Session {
    resetStore();
    db = openDatabase(":memory:");
    openStore(db);
    return getOrCreateRoom("g1", "g1-ch");
  }

  /** A finished play of a video, daysAgo days back. */
  function played(session: Session, video: string, daysAgo: number): void {
    const started = Date.now() - daysAgo * DAY;
    db!.prepare(
      `INSERT INTO plays (room_id, guild_id, video_id, title, author, duration_sec, started_at, ended_at, played_sec, outcome)
       VALUES (?, 'g1', ?, ?, 'Artist', 200, ?, ?, 200, 'finished')`,
    ).run(session.id, video, `title ${video}`, started, started + 200_000);
  }

  /** Runs /throwback with a stand-in for Discord's interaction; returns what it replied. */
  async function run(session: Session, options: { count?: number; before?: string } = {}) {
    const replies: unknown[] = [];
    const interaction = {
      guildId: "g1",
      channel: null,
      user: { id: "u1" },
      member: { displayName: "Caleb", roles: { cache: new Map() } },
      memberPermissions: { has: () => false },
      options: {
        getString: (name: string) => (name === "before" ? (options.before ?? null) : null),
        getInteger: (name: string) => (name === "count" ? (options.count ?? null) : null),
      },
      reply: async (r: unknown) => replies.push(r),
      deferReply: async () => {},
      editReply: async (r: unknown) => replies.push(r),
      followUp: async () => ({ id: "player", delete: async () => {}, edit: async () => {} }),
    };
    const command = commands.find((c) => c.data.name === "throwback")!;
    await command.execute(interaction as never, session);
    return replies as { content: string; flags?: number }[];
  }

  it("queues loved songs the room isn't already playing, as Throwbacks", async () => {
    const session = room();
    for (const v of ["a", "b", "c"]) for (const d of [100, 90, 80]) played(session, v, d);
    session.current = { ...track("c", 200), startedAtServerMs: Date.now(), pausedAtPositionSec: 0 };
    const [reply] = await run(session, { count: 5 });
    expect(reply!.content).toContain("Throwbacks");
    expect(session.current.videoId).toBe("c");
    expect(session.queue.map((t) => t.videoId).sort()).toEqual(["a", "b"]);
    expect(session.queue[0]!.addedBy).toEqual({ userId: "u1", name: "Caleb" });
  });

  it("says why nothing qualifies, and what dates it reads, privately", async () => {
    const session = room();
    for (const d of [100, 90]) played(session, "a", d);
    const [none] = await run(session);
    expect(none!.content).toMatch(/^No throwbacks yet\. A song becomes one once this server has played it on 3 different days/);
    expect(none!.flags).toBeDefined();
    const [bad] = await run(session, { before: "last spring" });
    expect(bad!.content).toBe("Couldn't read `last spring` as a date. Try 2026, 2026-03 or 2026-03-15.");
    const [before] = await run(session, { before: "2020" });
    expect(before!.content).toMatch(/^No throwbacks from before 2020 yet\./);
    expect(session.queue).toEqual([]);
  });
});
