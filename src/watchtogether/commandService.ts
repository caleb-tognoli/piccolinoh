// Commands typed into the site's command box (/seek 1:23, /thisis …). They're
// the Discord bot's commands (src/bot/commandSpecs.ts), handed in with
// setCommandService like the lookups, so the site and Discord stay in step.
import type { Session } from "./session.js";

/** One option of a command, as both Discord and the site's box show it. */
export type CommandOption = { name: string; description: string; required?: boolean } & (
  | {
      type: "string";
      maxLength?: number;
      choices?: { name: string; value: string }[];
      /** Suggest the guild's playlist names. */
      autocomplete?: "playlist";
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
}

/** What a command did, in plain text for a toast; or why it didn't. */
export type CommandReply = { ok: true; text: string } | { ok: false; error: string };

export interface CommandService {
  list(): SiteCommand[];
  run(caller: CommandCaller, name: string, args: Record<string, unknown>): Promise<CommandReply>;
}

let service: CommandService | undefined;

export function setCommandService(s: CommandService | undefined): void {
  service = s;
}

export function commandService(): CommandService | undefined {
  return service;
}
