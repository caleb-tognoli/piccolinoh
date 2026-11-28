import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { cleanSegments, getSegments, type RawSegment } from "../src/bot/sponsorblock.js";

const raw = (category: string, start: number, end: number, actionType = "skip"): RawSegment => ({
  category,
  actionType,
  segment: [start, end],
});

describe("cleanSegments", () => {
  it("keeps the kinds the site skips, in order, named the site's way", () => {
    expect(
      cleanSegments([
        raw("outro", 200, 230),
        raw("music_offtopic", 0, 25),
        raw("selfpromo", 100, 110),
        raw("interaction", 120, 125),
        raw("sponsor", 60, 90),
        raw("intro", 30, 40),
      ]),
    ).toEqual([
      { kind: "nonMusic", startSec: 0, endSec: 25 },
      { kind: "intro", startSec: 30, endSec: 40 },
      { kind: "sponsor", startSec: 60, endSec: 90 },
      { kind: "promo", startSec: 100, endSec: 110 },
      { kind: "promo", startSec: 120, endSec: 125 },
      { kind: "outro", startSec: 200, endSec: 230 },
    ]);
  });

  it("drops other categories, non-skip actions and segments under 2 s", () => {
    expect(
      cleanSegments([
        raw("preview", 0, 20),
        raw("filler", 30, 60),
        raw("sponsor", 70, 80, "mute"),
        raw("intro", 90, 91.5),
        raw("poi_highlight", 100, 100),
      ]),
    ).toEqual([]);
  });

  it("merges overlapping segments, keeping the longer one's kind", () => {
    expect(cleanSegments([raw("intro", 0, 10), raw("music_offtopic", 5, 40), raw("sponsor", 40, 50)])).toEqual([
      { kind: "nonMusic", startSec: 0, endSec: 40 },
      { kind: "sponsor", startSec: 40, endSec: 50 },
    ]);
  });
});

describe("getSegments", () => {
  const prefix = createHash("sha256").update("vid").digest("hex").slice(0, 4);

  it("asks by hash prefix only and picks the video's entry", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request) =>
      Response.json([
        { videoID: "other", segments: [raw("sponsor", 0, 30)] },
        { videoID: "vid", segments: [raw("intro", 0, 12)] },
      ]),
    );
    expect(await getSegments("vid", fetchImpl as typeof fetch)).toEqual([{ kind: "intro", startSec: 0, endSec: 12 }]);
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(url.pathname).toBe(`/api/skipSegments/${prefix}`);
    expect(url.href).not.toContain("vid");
    expect(JSON.parse(url.searchParams.get("categories")!)).toContain("music_offtopic");
  });

  it("counts a 404 or a missing entry as none", async () => {
    expect(await getSegments("vid", (async () => new Response("Not Found", { status: 404 })) as typeof fetch)).toEqual([]);
    expect(await getSegments("vid", (async () => Response.json([])) as typeof fetch)).toEqual([]);
  });

  it("fails on other errors, so the lookup is retried next play", async () => {
    await expect(getSegments("vid", (async () => new Response("", { status: 502 })) as typeof fetch)).rejects.toThrow(
      "502",
    );
  });
});
