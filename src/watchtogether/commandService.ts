// Commands typed into the site's command box (/seek 1:23, /thisis …). They're
// the Discord bot's commands (src/bot/commandSpecs.ts), handed in with
// setCommandService like the lookups, so the site and Discord stay in step.
import type { Actor } from "./rights.js";
import type { Session } from "./session.js";

/** One option of a command, as both Discord and the site's box show it. */
export type CommandOption = { name: string; description: string; required?: boolean } & (
  | {
      type: "string";
      maxLength?: number;
      choices?: { name: string; value: string }[];
      /** Suggest the guild's playlist names, or time zones. */
      autocomplete?: "playlist" | "timezone";
      /** Its choices depend on the room and the other options: the site asks for them (CommandService.choices). */
      loadChoices?: true;
    }
  | { type: "integer"; min?: number; max?: number }
  | { type: "boolean" }
);

/** A command as the site lists it. */
export interface SiteCommand {
  /** "seek", or "playlist play" for a subcommand. */
  name: string;
  description: string;
  options: CommandOption[];
  /** Only named browsers (a /join link) may run it. */
  named: boolean;
}

export interface CommandCaller {
  session: Session;
  name?: string;
  userId?: string;
  /** Who they are to the DJ rules; absent, nothing is refused. */
  actor?: Actor;
}

/** A choice for an option, as Discord's autocomplete and the site's dropdown show it. */
export interface CommandChoice {
  name: string;
  value: string;
}

/**
 * What a command did, in plain text for a toast; or why it didn't. `open` is
 * an address the toast offers to open; `undo` names what its Undo takes back.
 */
export type CommandReply = { ok: true; text: string; open?: string; undo?: "relive" } | { ok: false; error: string };

export interface CommandService {
  list(): SiteCommand[];
  run(caller: CommandCaller, name: string, args: Record<string, unknown>): Promise<CommandReply>;
  /** The choices for an option marked `loadChoices`, given the other options filled in so far. */
  choices(
    caller: CommandCaller,
    name: string,
    option: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; choices: CommandChoice[] } | { ok: false; error: string }>;
}

let service: CommandService | undefined;

export function setCommandService(s: CommandService | undefined): void {
  service = s;
}

export function commandService(): CommandService | undefined {
  return service;
}
