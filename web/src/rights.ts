// What this browser may do in the room, as the server tells it (its server's DJ
// role and guest setting, /settings in Discord). Controls it may not use are
// hidden; the server checks every action anyway and says why it refused one.
import { signal } from "@preact/signals";
import type { WSClient } from "./net";
import { showToast } from "./store";

export interface Rights {
  /** May use the controls at all (false for guests where they may only watch). */
  control: boolean;
  /** May do everything, other people's tracks included. */
  dj: boolean;
  /** May change the server's settings. */
  admin: boolean;
}

/** Until the server says otherwise, what most rooms allow: everything. */
const OPEN: Rights = { control: true, dj: true, admin: false };

export const rights = signal<Rights>(OPEN);
/** This browser's Discord id, when it has one: tracks it added are its own. */
export const myUserId = signal<string | undefined>(undefined);

/** Whether this browser may skip, remove or move `track` (absent: nothing there). */
export function mayHandle(track: { addedBy?: { userId: string } } | null | undefined): boolean {
  const { control, dj } = rights.value;
  if (dj || !track) return control;
  return control && myUserId.value !== undefined && track.addedBy?.userId === myUserId.value;
}

export function attachRights(client: WSClient): void {
  client.on("welcome", (msg) => {
    myUserId.value = msg.userId;
  });
  client.on("rights", (msg) => {
    rights.value = msg.rights;
  });
  client.on("refused", (msg) => {
    showToast(msg.error, { durationMs: 4000 });
  });
}

export function resetRights(): void {
  rights.value = OPEN;
  myUserId.value = undefined;
}
