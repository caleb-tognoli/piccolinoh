// Rooms this browser has joined, newest first, for the start page and for
// rejoining by name. Each keeps the month-long token the server hands a named
// browser; tokens never stay in the address bar, so a copied URL shares the
// room, not the person.

export interface SavedRoom {
  sessionId: string;
  channelName?: string;
  /** Latest token from the server; absent for a guest. */
  token?: string;
  lastSeen: number;
}

export const MAX_ROOMS = 10;

/** What a join token says about its holder. A UI hint only: the server verifies tokens itself. */
export interface TokenInfo {
  name?: string;
  guildName?: string;
  /** Expiry, ms since the epoch. */
  exp?: number;
}

export function tokenInfo(token: string | undefined): TokenInfo {
  const payloadB64 = token?.split(".")[0];
  if (!payloadB64) return {};
  try {
    const bytes = Uint8Array.from(atob(payloadB64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { dn?: unknown; gn?: unknown; exp?: unknown };
    return {
      ...(typeof payload.dn === "string" ? { name: payload.dn } : {}),
      ...(typeof payload.gn === "string" ? { guildName: payload.gn } : {}),
      ...(typeof payload.exp === "number" ? { exp: payload.exp } : {}),
    };
  } catch {
    return {}; // malformed token; joins as a guest
  }
}

/** A token that names someone and hasn't expired (by its own claim). */
export function isLive(token: string | undefined, now = Date.now()): token is string {
  const { name, exp } = tokenInfo(token);
  return name !== undefined && exp !== undefined && exp > now;
}

/** The link's token unless it has run out and the saved one hasn't. */
export function pickToken(linkToken: string | undefined, saved: string | undefined, now = Date.now()): string | undefined {
  if (isLive(linkToken, now)) return linkToken;
  if (isLive(saved, now)) return saved;
  return linkToken;
}

/** `rooms` with `update` merged into its room, moved to the front, capped at MAX_ROOMS. */
export function upsertRoom(rooms: SavedRoom[], update: Partial<SavedRoom> & { sessionId: string }): SavedRoom[] {
  const old = rooms.find((r) => r.sessionId === update.sessionId);
  const merged: SavedRoom = { ...old, lastSeen: 0, ...update };
  if ("token" in update && update.token === undefined) delete merged.token;
  return [merged, ...rooms.filter((r) => r.sessionId !== update.sessionId)].slice(0, MAX_ROOMS);
}

export function removeRoom(rooms: SavedRoom[], sessionId: string): SavedRoom[] {
  return rooms.filter((r) => r.sessionId !== sessionId);
}

/** Only well-formed entries survive, so a hand-edited or old value can't break the start page. */
export function parseRooms(raw: string | null): SavedRoom[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .filter((r) => typeof r["sessionId"] === "string" && r["sessionId"] !== "" && typeof r["lastSeen"] === "number")
    .map((r) => ({
      sessionId: r["sessionId"] as string,
      lastSeen: r["lastSeen"] as number,
      ...(typeof r["channelName"] === "string" ? { channelName: r["channelName"] } : {}),
      ...(typeof r["token"] === "string" ? { token: r["token"] } : {}),
    }))
    .slice(0, MAX_ROOMS);
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", or a date. */
export function lastVisited(ms: number, now = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.floor(h / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
