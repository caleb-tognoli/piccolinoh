// The centered search and command box: what it's open for, and the commands it offers.
import { signal } from "@preact/signals";
import { request } from "./playlists";
import type { SiteCommand } from "./protocol";

/** Where found songs go: the queue (where commands work too), or one playlist. */
export type BoxTarget = { kind: "queue" } | { kind: "playlist"; playlistId: number; name: string };

/** The open box, or null; `seq` remounts its contents on every open. */
export const box = signal<{ target: BoxTarget; text: string; seq: number } | null>(null);
let seq = 0;

/** Opens the box, optionally with text already typed ("/" lists the commands). */
export function openBox(text = "", target: BoxTarget = { kind: "queue" }): void {
  box.value = { target, text, seq: ++seq };
}

export function closeBox(): void {
  box.value = null;
}

/** The server's commands, fetched the first time the box needs them. */
export const commands = signal<SiteCommand[] | null>(null);
let loading = false;

export async function loadCommands(): Promise<void> {
  if (commands.value || loading) return;
  loading = true;
  const reply = await request<{ commands: SiteCommand[] }>({ kind: "commands" });
  loading = false;
  if (reply.ok && reply.data) commands.value = reply.data.commands;
}
