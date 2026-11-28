import { describe as group, expect, it } from "vitest";
import {
  describe,
  esc,
  formatDuration,
  historyView,
  logLine,
  PAGE_SIZE,
  playerView,
  progressBar,
  queueEtas,
  queueView,
  statsView,
  type V2Message,
} from "../src/bot/views.js";
import { createSession, type Session } from "../src/watchtogether/session.js";
import type { PersonalStats, ServerStats } from "../src/watchtogether/stats.js";
import { track } from "./helpers.js";

interface Node {
  type: number;
  content?: string;
  custom_id?: string;
  label?: string;
  disabled?: boolean;
  components?: Node[];
  accessory?: Node;
}

/** Builds the message (running discord.js validation) and flattens every component. */
function flatten(message: V2Message): Node[] {
  const out: Node[] = [];
  const walk = (n: Node) => {
    out.push(n);
    n.components?.forEach(walk);
    if (n.accessory) walk(n.accessory);
  };
  message.components.forEach((c) => walk(c.toJSON() as Node));
  return out;
}

const texts = (m: V2Message) =>
  flatten(m)
    .map((n) => n.content)
    .filter(Boolean)
    .join("\n");
const buttons = (m: V2Message) => flatten(m).filter((n) => n.type === 2);

function playing(...queued: string[]): Session {
  const s = createSession("g");
  s.current = { ...track("cur", 222), startedAtServerMs: Date.now() };
  s.queue = queued.map((id) => track(id));
  return s;
}

group("formatting", () => {
  it("formats durations with hours when needed", () => {
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3725)).toBe("1:02:05");
  });

  it("escapes markdown and link brackets", () => {
    expect(esc("a_b [x]*")).toBe("a\\_b \\[x\\]\\*");
  });

  it("describes actions as verb phrases and log lines", () => {
    expect(describe({ kind: "skip", title: "A", by: "Caleb" })).toBe("skipped **A**");
    expect(describe({ kind: "enqueue", title: "Z", count: 1, position: 5 })).toBe("queued **Z** (#5)");
    expect(describe({ kind: "enqueue", title: "Mix", count: 24, position: 2 })).toBe("queued 24 tracks from **Mix**");
    expect(describe({ kind: "enqueue", title: "", count: 3 })).toBe("queued 3 tracks");
    expect(describe({ kind: "clear", count: 1 })).toBe("cleared 1 track");
    expect(describe({ kind: "enqueue", title: "Z", count: 1, position: 3, fromSec: 90 })).toBe("queued **Z** from 1:30 (#3)");
    expect(describe({ kind: "enqueue", title: "Z", count: 1, position: 5, alsoAt: 2 })).toBe("queued **Z** (#5) · also at #2");
    expect(describe({ kind: "enqueue", title: "Z", count: 1, position: 5, alsoAt: "now" })).toBe(
      "queued **Z** (#5) · already playing",
    );
    expect(describe({ kind: "enqueue", title: "Mix", count: 24, alreadyQueued: 3 })).toBe(
      "queued 24 tracks from **Mix** · incl. 3 already queued",
    );
    expect(describe({ kind: "enqueue", title: "Mix", count: 12, of: 14, dropped: "2 not found on YouTube" })).toBe(
      "queued 12 of 14 tracks from **Mix** · 2 not found on YouTube",
    );
    expect(describe({ kind: "enqueue", title: "Z", count: 1, of: 2, dropped: "1 not found on YouTube" })).toBe(
      "queued **Z** (1 of 2) · 1 not found on YouTube",
    );
    expect(describe({ kind: "enqueue", title: "Z", count: 1, position: 1, next: true })).toBe("queued **Z** to play next");
    expect(describe({ kind: "enqueue", title: "Mix", count: 3, position: 1, next: true })).toBe(
      "queued 3 tracks from **Mix** to play next",
    );
    expect(describe({ kind: "shuffle", count: 7 })).toBe("shuffled 7 tracks");
    expect(describe({ kind: "skipSegment", title: "A", segment: "intro" })).toBe("skipped the intro of **A**");
    expect(describe({ kind: "skipSegment", title: "A", segment: "nonMusic" })).toBe("skipped the non-music part of **A**");
    expect(logLine("skipped **A**", "Ca_leb")).toBe("-# Ca\\_leb skipped **A**");
    expect(logLine("queue finished")).toBe("-# Queue finished");
  });

  it("draws a progress bar", () => {
    expect(progressBar(0, 120)).toBe("`0:00` ●─────────── `2:00`");
    expect(progressBar(60, 120)).toBe("`1:00` ▬▬▬▬▬▬●───── `2:00`");
    expect(progressBar(500, 120)).toBe("`8:20` ▬▬▬▬▬▬▬▬▬▬▬● `2:00`");
  });
});

group("playerView", () => {
  it("shows now playing, a live countdown and controls, with no up next or queue", () => {
    const s = playing("n1", "n2", "n3");
    s.current!.startedAtServerMs = 1_000_000;
    const view = playerView(s);
    const t = texts(view);
    expect(t).toContain("-# **NOW PLAYING**\n**[title cur](https://youtu.be/cur)**\nauthor");
    expect(t).not.toContain("added by");
    expect(t).toContain("`3:42` · ends <t:1222:R>");
    expect(t).not.toContain("Up next");
    expect(t).not.toContain("Autoplay");
    expect(buttons(view).map((b) => b.label)).toEqual(["⏸ Pause", "⏭ Skip", "🔗 Join"]);
  });

  it("flips the toggle when paused and notes autoplay off", () => {
    const s = playing();
    s.current!.pausedAtPositionSec = 10;
    s.autoplay = false;
    const view = playerView(s);
    expect(texts(view)).toContain("-# **PAUSED**");
    expect(texts(view)).toContain("`0:10`");
    expect(texts(view)).toContain("Autoplay off · stops after this track");
    expect(buttons(view)[0]!.label).toBe("▶ Resume");
  });

  it("offers 'Play next' when stopped with a queue", () => {
    const s = createSession("g");
    s.queue = [track("n1")];
    s.autoplay = false;
    const view = playerView(s);
    expect(texts(view)).toContain("-# **STOPPED**");
    expect(buttons(view).map((b) => [b.label, b.custom_id])).toEqual([
      ["▶ Play next", "player:skip"],
      ["🔗 Join", "player:join"],
    ]);
  });

  it("puts who added the track on a muted line under the artist", () => {
    const s = playing();
    s.current!.addedBy = { userId: "1", name: "Ca_leb" };
    expect(texts(playerView(s))).toContain("author\n-# added by Ca\\_leb");
  });

  it("collapses to an idle line", () => {
    const view = playerView(createSession("g"));
    expect(texts(view)).toBe("Nothing playing · `/play` to queue something");
    expect(buttons(view).map((b) => b.label)).toEqual(["🔗 Join"]);
  });
});

group("queueEtas", () => {
  it("counts down from the rest of the current track", () => {
    const s = playing("a", "b");
    s.current!.startedAtServerMs = 0;
    expect(queueEtas(s, 22_000)).toEqual([200, 210]);
  });

  it("counts a track queued from a timestamp from there", () => {
    const s = playing("a", "b", "c");
    s.current!.startedAtServerMs = 0;
    s.queue[0]!.startSec = 4;
    expect(queueEtas(s, 22_000)).toEqual([200, 206, 216]);
  });

  it("is unknown while paused or with autoplay off", () => {
    const s = playing("a");
    s.autoplay = false;
    expect(queueEtas(s)).toBeUndefined();
    s.autoplay = true;
    s.current!.pausedAtPositionSec = 1;
    expect(queueEtas(s)).toBeUndefined();
  });
});

group("queueView", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `v${i}`);

  it("pages tracks with per-track buttons that name the track", () => {
    const view = queueView(playing(...ids), 1);
    const t = texts(view);
    expect(t).toContain("**Queue** · 12 tracks");
    expect(t).toContain("`6.` **title v5**");
    expect(t).toMatch(/`6\.` [^\n]* · \*in \d+:\d\d\*/);
    expect(t).not.toContain("`5.`");
    expect(t).not.toContain("`11.`");
    const b = buttons(view);
    expect(b.filter((x) => x.custom_id?.startsWith("queue:rm:"))).toHaveLength(PAGE_SIZE);
    expect(b.find((x) => x.custom_id === "queue:down:1:5:v5")).toBeDefined();
    expect(b.find((x) => x.label === "2/3")?.disabled).toBe(true);
    expect(b.find((x) => x.label === "⏮")?.custom_id).toBe("queue:page:0:first");
    expect(b.find((x) => x.label === "⏭")?.custom_id).toBe("queue:page:2:last");
    expect(b.find((x) => x.custom_id === "queue:top:1:5:v5")?.label).toBe("⏫");
  });

  it("disables moves that would leave the queue, and stays under the component cap", () => {
    const view = queueView(playing(...ids), 2);
    const b = buttons(view);
    expect(b.find((x) => x.custom_id === "queue:down:2:11:v11")?.disabled).toBe(true);
    expect(b.find((x) => x.label === "▶")?.disabled).toBe(true);
    expect(b.find((x) => x.label === "⏭")?.disabled).toBe(true);
    expect(b.find((x) => x.label === "⏮")?.disabled).toBe(false);
    const first = buttons(queueView(playing(...ids), 0));
    expect(first.find((x) => x.custom_id === "queue:top:0:0:v0")?.disabled).toBe(true);
    expect(first.find((x) => x.custom_id === "queue:up:0:0:v0")?.disabled).toBe(true);
    expect(flatten(queueView(playing(...ids), 0)).length).toBeLessThanOrEqual(40);
  });

  it("clamps out-of-range pages and uses unique custom ids", () => {
    const view = queueView(playing(...ids), 99);
    expect(texts(view)).toContain("`11.`");
    const customIds = buttons(view).map((b) => b.custom_id);
    expect(new Set(customIds).size).toBe(customIds.length);
  });

  it("says when the queue is empty and shows a notice", () => {
    const view = queueView(playing(), 0, "Removed **x**");
    expect(texts(view)).toContain("**Queue** is empty");
    expect(texts(view)).toContain("-# ✓ Removed **x**");
    expect(buttons(view).map((b) => [b.label, b.custom_id])).toEqual([["↻", "queue:page:0:refresh"]]);
  });
});

group("historyView", () => {
  it("lists newest first with re-queue buttons keyed to history indexes", () => {
    const s = createSession("g");
    s.history = Array.from({ length: 7 }, (_, i) => track(`h${i}`));
    const view = historyView(s, 0);
    const t = texts(view);
    expect(t.indexOf("title h6")).toBeLessThan(t.indexOf("title h2"));
    expect(t).not.toContain("title h1");
    const b = buttons(view);
    expect(b[0]!.custom_id).toBe("history:page:0:refresh");
    expect(b[1]!.custom_id).toBe("history:add:0:6:h6");
    expect(b[1]!.label).toBe("➕");
    expect(b.map((x) => x.label)).toEqual(expect.arrayContaining(["⏮", "◀", "1/2", "▶", "⏭"]));
  });

  it("handles an empty history", () => {
    const view = historyView(createSession("g"), 0);
    expect(texts(view)).toBe("Nothing has played yet.");
    expect(buttons(view)).toHaveLength(0);
  });
});

group("statsView", () => {
  const server: ServerStats = {
    kind: "server",
    period: "month",
    plays: 12,
    playedSec: 3 * 3600,
    tracks: 9,
    people: 3,
    topTracks: [{ videoId: "a", title: "Song *A*", author: "Artist", plays: 4 }],
    topArtists: [{ name: "Artist", plays: 7 }],
    topDjs: [{ userId: "111", plays: 8, finishRate: 0.75 }],
    topListeners: [{ userId: "222", listenedSec: 2 * 3600 }],
  };

  it("shows the server's totals and top lists, naming people by mention", () => {
    const content = texts(statsView(server));
    expect(content).toContain("**Server stats** · last 30 days");
    expect(content).toContain("12 plays · 3 h of music · 9 tracks · 3 listeners");
    expect(content).toContain("`1.` **Song \\*A\\*** — Artist · 4 plays");
    expect(content).toContain("`1.` Artist · 7 plays");
    expect(content).toContain("`1.` <@111> · 8 plays queued · 75% finished");
    expect(content).toContain("`1.` <@222> · 2 h");
  });

  it("switches periods in place, and offers each clicker their own", () => {
    const view = statsView(server);
    expect(buttons(view).map((b) => [b.custom_id, b.disabled ?? false])).toEqual([
      ["stats:p:week:server", false],
      ["stats:p:month:server", true],
      ["stats:p:year:server", false],
      ["stats:p:all:server", false],
      ["stats:me:month", false],
    ]);
  });

  it("says when nothing played", () => {
    const empty = { ...server, plays: 0, playedSec: 0, tracks: 0, people: 0, topTracks: [], topArtists: [], topDjs: [], topListeners: [] };
    expect(texts(statsView({ ...empty, period: "week" }))).toBe("**Server stats** · last 7 days\nNothing played in the last 7 days.");
    expect(texts(statsView({ ...empty, period: "all" }))).toContain("Nothing played here yet.");
  });

  const person: PersonalStats = {
    kind: "person",
    period: "year",
    userId: "111",
    optedOut: false,
    listenedSec: 45 * 60,
    heard: 10,
    topTracks: [],
    topArtists: [{ name: "Artist", plays: 10 }],
    queued: 4,
    finishRate: 0.5,
    skips: 2,
  };

  it("shows one person's stats, with their own period buttons", () => {
    const view = statsView(person);
    const content = texts(view);
    expect(content).toContain("**Stats for <@111>** · last 365 days");
    expect(content).toContain("45 min listened · heard 10 plays · queued 4 plays · 50% finished · skipped 2 tracks");
    expect(content).not.toContain("Top tracks");
    expect(buttons(view).map((b) => b.custom_id)).toEqual([
      "stats:p:week:111",
      "stats:p:month:111",
      "stats:p:year:111",
      "stats:p:all:111",
    ]);
  });

  it("notes when someone left stats with /privacy", () => {
    expect(texts(statsView({ ...person, optedOut: true }))).toContain("Left out of stats with `/privacy`");
  });
});
