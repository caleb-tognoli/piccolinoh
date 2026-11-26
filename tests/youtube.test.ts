import { describe, expect, it } from "vitest";
import { baseTitle, cleanChapters, parsePlays, parseVideoCount } from "../src/bot/youtube.js";

describe("parsePlays", () => {
  it("reads YouTube Music play counts", () => {
    expect(parsePlays("Opalite Taylor Swift 290M plays")).toBe(290e6);
    expect(parsePlays("4.5B plays")).toBe(4.5e9);
    expect(parsePlays("12K plays")).toBe(12e3);
    expect(parsePlays("1,234 plays")).toBe(1234);
  });

  it("returns 0 when there is no count", () => {
    expect(parsePlays(undefined)).toBe(0);
    expect(parsePlays("Lontano N/A")).toBe(0);
  });
});

describe("baseTitle", () => {
  it("drops version suffixes", () => {
    expect(baseTitle("Patient Zero (Piano Version)")).toBe("patient zero");
    expect(baseTitle("Patient Zero [Acoustic]")).toBe("patient zero");
    expect(baseTitle("Patient Zero - Live")).toBe("patient zero");
    expect(baseTitle("Patient Zero")).toBe("patient zero");
  });

  it("keeps a title that is only a bracket", () => {
    expect(baseTitle("(Intro)")).toBe("(intro)");
  });
});

describe("parseVideoCount", () => {
  it("reads a playlist's video count", () => {
    expect(parseVideoCount("982 videos")).toBe(982);
    expect(parseVideoCount("1,234 videos")).toBe(1234);
    expect(parseVideoCount("1 video")).toBe(1);
    expect(parseVideoCount(undefined)).toBeUndefined();
    expect(parseVideoCount("No videos")).toBeUndefined();
  });
});

describe("cleanChapters", () => {
  it("orders chapters, trims titles and starts the first at 0", () => {
    expect(
      cleanChapters(
        [
          { title: " Two ", startMs: 60_000 },
          { title: "One", startMs: 1_500 },
          { title: "Three", startMs: 120_000 },
        ],
        300,
      ),
    ).toEqual([
      { title: "One", startSec: 0 },
      { title: "Two", startSec: 60 },
      { title: "Three", startSec: 120 },
    ]);
  });

  it("drops duplicates and chapters past the end", () => {
    const raw = [
      { title: "One", startMs: 0 },
      { title: "One again", startMs: 0 },
      { title: "Two", startMs: 60_000 },
      { title: "Late", startMs: 400_000 },
    ];
    expect(cleanChapters(raw, 300).map((c) => c.title)).toEqual(["One", "Two"]);
  });

  it("counts fewer than two chapters as none", () => {
    expect(cleanChapters([{ title: "Only", startMs: 0 }], 300)).toEqual([]);
    expect(cleanChapters([], 300)).toEqual([]);
  });
});
