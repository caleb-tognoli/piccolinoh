import { describe, expect, it } from "vitest";
import { signJoinToken } from "../src/joinToken.js";
import { isLive, lastVisited, MAX_ROOMS, parseRooms, pickToken, removeRoom, upsertRoom, tokenInfo } from "../web/src/lib/rooms.js";

const NOW = Date.UTC(2026, 10, 27, 12);
const token = (exp: number, extra: { gn?: string } = {}) => signJoinToken({ sid: "room", gid: "guild", dn: "Alice", uid: "111", exp, ...extra });

describe("saved rooms", () => {
  it("reads the name, server and expiry from a token", () => {
    expect(tokenInfo(token(NOW + 1_000, { gn: "Night Owls" }))).toEqual({ name: "Alice", guildName: "Night Owls", exp: NOW + 1_000 });
    expect(tokenInfo("garbage")).toEqual({});
    expect(tokenInfo(undefined)).toEqual({});
  });

  it("prefers the link's token unless it has run out and the saved one hasn't", () => {
    const live = token(NOW + 60_000);
    const expired = token(NOW - 1);
    const saved = token(NOW + 30 * 86_400_000);
    expect(pickToken(live, saved, NOW)).toBe(live);
    expect(pickToken(expired, saved, NOW)).toBe(saved);
    expect(pickToken(undefined, saved, NOW)).toBe(saved);
    expect(pickToken(expired, undefined, NOW)).toBe(expired);
    expect(isLive(expired, NOW)).toBe(false);
  });

  it("moves a joined room to the front, keeps what the update leaves out, and caps the list", () => {
    let rooms = upsertRoom([], { sessionId: "a", channelName: "music", token: "t1", lastSeen: 1 });
    rooms = upsertRoom(rooms, { sessionId: "b", lastSeen: 2 });
    rooms = upsertRoom(rooms, { sessionId: "a", lastSeen: 3 });
    expect(rooms).toEqual([
      { sessionId: "a", channelName: "music", token: "t1", lastSeen: 3 },
      { sessionId: "b", lastSeen: 2 },
    ]);

    // Joined as a guest this time: the old token didn't work.
    expect(upsertRoom(rooms, { sessionId: "a", token: undefined, lastSeen: 4 })[0]).toEqual({ sessionId: "a", channelName: "music", lastSeen: 4 });

    for (let i = 0; i < MAX_ROOMS + 5; i++) rooms = upsertRoom(rooms, { sessionId: `r${i}`, lastSeen: 10 + i });
    expect(rooms).toHaveLength(MAX_ROOMS);
    expect(rooms[0]!.sessionId).toBe(`r${MAX_ROOMS + 4}`);
    expect(removeRoom(rooms, rooms[0]!.sessionId)).toHaveLength(MAX_ROOMS - 1);
  });

  it("keeps only well-formed entries from storage", () => {
    const raw = JSON.stringify([
      { sessionId: "a", lastSeen: 1, channelName: "music", token: "t", junk: true },
      { sessionId: "", lastSeen: 1 },
      { sessionId: "b" },
      null,
      "x",
    ]);
    expect(parseRooms(raw)).toEqual([{ sessionId: "a", lastSeen: 1, channelName: "music", token: "t" }]);
    expect(parseRooms("{")).toEqual([]);
    expect(parseRooms('{"a":1}')).toEqual([]);
    expect(parseRooms(null)).toEqual([]);
  });

  it("says when a room was last visited", () => {
    expect(lastVisited(NOW - 10_000, NOW)).toBe("just now");
    expect(lastVisited(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
    expect(lastVisited(NOW - 3 * 3_600_000, NOW)).toBe("3 h ago");
    expect(lastVisited(NOW - 30 * 3_600_000, NOW)).toBe("yesterday");
    expect(lastVisited(NOW - 4 * 86_400_000, NOW)).toBe("4 days ago");
  });
});
