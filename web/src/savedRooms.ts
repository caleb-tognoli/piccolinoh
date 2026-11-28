import { signal } from "@preact/signals";
import { parseRooms, removeRoom, type SavedRoom, upsertRoom } from "./lib/rooms";

const ROOMS_KEY = "piccolinoh:rooms";

function read(): SavedRoom[] {
  try {
    return parseRooms(localStorage.getItem(ROOMS_KEY));
  } catch {
    return []; // storage blocked (private window, site data off)
  }
}

/** Rooms this browser has joined, newest first. */
export const savedRooms = signal<SavedRoom[]>(read());

function write(rooms: SavedRoom[]): void {
  savedRooms.value = rooms;
  try {
    localStorage.setItem(ROOMS_KEY, JSON.stringify(rooms));
  } catch {
    // the list just won't outlive this tab
  }
}

// Another tab joined or forgot a room.
window.addEventListener("storage", (ev) => {
  if (ev.key === ROOMS_KEY) savedRooms.value = read();
});

export function rememberRoom(update: Partial<SavedRoom> & { sessionId: string }): void {
  // Re-read first: another tab may have written since this one loaded.
  write(upsertRoom(read(), { ...update, lastSeen: Date.now() }));
}

export function forgetRoom(sessionId: string): void {
  write(removeRoom(read(), sessionId));
}

export function savedToken(sessionId: string): string | undefined {
  return read().find((r) => r.sessionId === sessionId)?.token;
}

/** Keeps the rooms but not the names: every room rejoins as a guest (or by a sign-in). */
export function forgetTokens(): void {
  write(read().map(({ token: _t, ...room }) => room));
}
