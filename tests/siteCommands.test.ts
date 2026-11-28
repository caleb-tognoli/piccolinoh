import { describe, expect, it } from "vitest";
import { plainText } from "../src/bot/siteCommands.js";
import { esc } from "../src/bot/views.js";

describe("plainText", () => {
  it("drops bold markers and undoes escapes", () => {
    expect(plainText(`Queued **${esc("Bad_Boys *live* [HD]")}**`)).toBe("Queued Bad_Boys *live* [HD]");
    expect(plainText(`Made **${esc("a**b")}** with 2 tracks`)).toBe("Made a**b with 2 tracks");
  });
});
