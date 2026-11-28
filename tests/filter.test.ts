import { describe, expect, it } from "vitest";
import { fold, trackFilter } from "../web/src/lib/filter.js";

const t = (title: string, author = "someone") => ({ title, author });

describe("track filter", () => {
  it("is off for an empty or blank query", () => {
    expect(trackFilter("")).toBeUndefined();
    expect(trackFilter("   ")).toBeUndefined();
  });

  it("matches title or channel, ignoring case and accents", () => {
    const f = trackFilter("beyonce")!;
    expect(f(t("Halo", "Beyoncé"))).toBe(true);
    expect(f(t("BEYONCÉ – Halo"))).toBe(true);
    expect(f(t("Halo", "Leona Lewis"))).toBe(false);
    expect(trackFilter("Café")!(t("cafe del mar"))).toBe(true);
  });

  it("needs every word, in any order, across title and channel", () => {
    const f = trackFilter("halo beyon")!;
    expect(f(t("Halo", "Beyoncé"))).toBe(true);
    expect(f(t("Halo", "Leona Lewis"))).toBe(false);
  });

  it("folds text", () => {
    expect(fold("Ñandú Über")).toBe("nandu uber");
  });
});
