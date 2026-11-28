// The site's command box runs the shared commands (commandSpecs.ts): only
// named browsers may run most of them, lookups count against the same
// allowance as the Add box, and what happened comes back as plain text.
import { config } from "../config.js";
import type { CommandCaller, CommandService } from "../watchtogether/commandService.js";
import { LOOKUPS_PER_MINUTE, oneAtATime, takeLookup } from "../watchtogether/lookups.js";
import { zoneFor } from "../watchtogether/settings.js";
import { type Args, type ArgValue, checkArgs, type CommandResult, type CommandSpec, commandSpecs, fullName } from "./commandSpecs.js";
import { capitalize, describe } from "./views.js";

/** "Fri 21 Nov, 23:14": a Discord timestamp as the site shows it. */
function dateText(sec: number, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  }).format(new Date(sec * 1000));
}

/** Discord markdown as plain text: bold markers dropped, escapes undone, timestamps written out in `zone`. */
export function plainText(markdown: string, zone = config.STATS_TIMEZONE): string {
  return markdown
    .replace(/(?<!\\)\*\*/g, "")
    .replace(/\\(.)/g, "$1")
    .replace(/<t:(\d+)(?::[a-zA-Z])?>/g, (_, sec: string) => dateText(Number(sec), zone));
}

/** The command `name`, if `caller` may use it from the site; or why not. */
function allowed(caller: CommandCaller, name: string): CommandSpec | string {
  const spec = commandSpecs.find((s) => fullName(s) === name);
  if (!spec) return `There's no /${name} here.`;
  if (spec.site === "named" && !caller.userId) return `Open your /join link from Discord to use /${name}.`;
  return spec;
}

/** The arguments filled in so far that have the right type, for choices that depend on them. */
function partialArgs(spec: CommandSpec, raw: Record<string, unknown>): Args {
  const args: Args = {};
  for (const opt of spec.options) {
    const value = raw[opt.name];
    const type = opt.type === "integer" ? "number" : opt.type;
    if (typeof value === type) args[opt.name] = value as ArgValue;
  }
  return args;
}

export const siteCommands: CommandService = {
  list: () =>
    commandSpecs.map((spec) => ({
      name: fullName(spec),
      description: spec.description,
      options: spec.options,
      named: spec.site === "named",
    })),

  async run(caller, name, raw) {
    const spec = allowed(caller, name);
    if (typeof spec === "string") return { ok: false, error: spec };
    const args = checkArgs(spec, raw);
    if (typeof args === "string") return { ok: false, error: args };
    if (spec.lookup && !takeLookup(caller.userId!)) {
      return { ok: false, error: `Slow down: ${LOOKUPS_PER_MINUTE} searches a minute.` };
    }
    const ctx = {
      session: caller.session,
      ...(caller.name ? { name: caller.name } : {}),
      ...(caller.userId ? { userId: caller.userId } : {}),
      ...(caller.actor ? { actor: caller.actor } : {}),
      defer: async () => {},
    };
    const run = (): Promise<CommandResult> => Promise.resolve(spec.run(ctx, args));
    const outcome = await (spec.lookup ? oneAtATime(run) : run());
    const zone = zoneFor(caller.session.guildId);
    if ("error" in outcome) return { ok: false, error: plainText(outcome.error, zone) };
    if ("message" in outcome) return { ok: true, text: plainText(outcome.message, zone), ...(outcome.open ? { open: outcome.open } : {}) };
    return { ok: true, text: plainText(capitalize(describe(outcome.action)), zone), ...(outcome.undo ? { undo: outcome.undo } : {}) };
  },

  async choices(caller, name, option, raw) {
    const spec = allowed(caller, name);
    if (typeof spec === "string") return { ok: false, error: spec };
    const opt = spec.options.find((o) => o.name === option);
    if (opt?.type !== "string" || !opt.loadChoices || !spec.choices) return { ok: false, error: `/${name} has no choices for ${option}.` };
    return { ok: true, choices: spec.choices({ session: caller.session }, option, partialArgs(spec, raw)) };
  },
};
