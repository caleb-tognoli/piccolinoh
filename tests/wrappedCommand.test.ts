import { describe, expect, it } from "vitest";
import { choosePeriod, periodChoices } from "../src/bot/wrapped.js";
import { type V2Message, wrappedView } from "../src/bot/views.js";
import { periodFromKey, periodsFromMonths } from "../src/watchtogether/calendar.js";
import type { Wrapped } from "../src/watchtogether/wrapped.js";

const UTC = "UTC";
const NOW = Date.UTC(2026, 10, 28, 12);
const offered = periodsFromMonths(["2026-10", "2026-11"].map((k) => periodFromKey(k, UTC)!), NOW, UTC);

interface Node {
  type: number;
  content?: string;
  url?: string;
  label?: string;
  components?: Node[];
}

function flatten(message: V2Message): Node[] {
  const out: Node[] = [];
  const walk = (n: Node) => {
    out.push(n);
    n.components?.forEach(walk);
  };
  message.components.forEach((c) => walk(c.toJSON() as Node));
  return out;
}
const texts = (m: V2Message) =>
  flatten(m)
    .map((n) => n.content)
    .filter(Boolean)
    .join("\n");
const links = (m: V2Message) => flatten(m).filter((n) => n.type === 2);

describe("/wrapped's period option", () => {
  it("defaults to this month, and takes keys or offered labels", () => {
    expect(choosePeriod(null, offered, UTC, NOW)?.key).toBe("2026-11");
    expect(choosePeriod("  ", offered, UTC, NOW)?.key).toBe("2026-11");
    expect(choosePeriod("2026-q4", offered, UTC, NOW)?.key).toBe("2026-Q4");
    expect(choosePeriod("october 2026", offered, UTC, NOW)?.key).toBe("2026-10");
    expect(choosePeriod("last summer", offered, UTC, NOW)).toBeNull();
  });

  it("autocompletes periods with plays, marking running ones", () => {
    expect(periodChoices(offered, "", NOW)).toEqual([
      { name: "November 2026 (so far)", value: "2026-11" },
      { name: "Q4 2026 (so far)", value: "2026-Q4" },
      { name: "2026 (so far)", value: "2026" },
      { name: "October 2026", value: "2026-10" },
    ]);
    expect(periodChoices(offered, "oct", NOW).map((c) => c.value)).toEqual(["2026-10"]);
    expect(periodChoices(offered, "q", NOW).map((c) => c.value)).toEqual(["2026-Q4"]);
  });
});

describe("wrappedView", () => {
  const base: Wrapped = {
    period: periodFromKey("2026-11", UTC)!,
    scope: "room",
    running: true,
    since: Date.UTC(2026, 10, 27, 15),
    plays: 12,
    playedSec: 3 * 3600,
    tracks: 9,
    people: 3,
    topTracks: [{ videoId: "v", title: "Song *one*", author: "Band", plays: 3 }],
    topArtists: [{ name: "Band", plays: 5 }],
    topDjs: [{ userId: "111", plays: 7 }],
    topListeners: [{ userId: "222", listenedSec: 7200 }],
    longestSession: { start: Date.UTC(2026, 10, 27, 20), end: Date.UTC(2026, 10, 27, 23), plays: 40, roomId: "r" },
    mostSkipped: { videoId: "x", title: "Nope", author: "A", skips: 4 },
  };

  it("shows the highlights and links to the site", () => {
    const view = wrappedView(base, "#music", "https://example.test/#wrapped/abc", UTC);
    const content = texts(view);
    expect(content).toContain("**🎁 Wrapped · November 2026** · #music");
    expect(content).toContain("-# So far, since Nov 27 · 3 h of music · 12 plays · 9 tracks · 3 listeners");
    expect(content).toContain("🎵 Top track: **Song \\*one\\*** — Band · 3 plays");
    expect(content).toContain("🎧 Top DJ: <@111> · 7 plays queued");
    expect(content).toContain("👂 Top listener: <@222> · 2 h");
    expect(content).toContain("🌙 Longest session: 3 h on Nov 27, 40 tracks");
    expect(content).toContain("⏭️ Most skipped: **Nope** · 4 skips");
    expect(links(view)).toMatchObject([{ url: "https://example.test/#wrapped/abc", label: "🎁 Open Wrapped" }]);
  });

  it("says when nothing played, pointing a channel at the server's", () => {
    const empty: Wrapped = { ...base, plays: 0, playedSec: 0, tracks: 0, people: 0, topTracks: [], topArtists: [], topDjs: [], topListeners: [] };
    const view = wrappedView(empty, "#music", undefined, UTC);
    expect(texts(view)).toContain("Nothing played in this channel yet this month.");
    expect(texts(view)).toContain("`server: True`");
    expect(links(view)).toEqual([]);
    const ended = wrappedView({ ...empty, scope: "server", running: false }, "Guild", undefined, UTC);
    expect(texts(ended)).toContain("Nothing played here in November 2026.");
    expect(texts(ended)).not.toContain("server: True");
  });
});
