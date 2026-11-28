// The site's command box runs the shared commands (commandSpecs.ts): only
// named browsers may run most of them, lookups count against the same
// allowance as the Add box, and what happened comes back as plain text.
import type { CommandService } from "../watchtogether/commandService.js";
import { LOOKUPS_PER_MINUTE, oneAtATime, takeLookup } from "../watchtogether/lookups.js";
import { checkArgs, type CommandResult, commandSpecs, fullName } from "./commandSpecs.js";
import { capitalize, describe } from "./views.js";

/** Discord markdown as plain text: bold markers dropped, escapes undone. */
export function plainText(markdown: string): string {
  return markdown.replace(/(?<!\\)\*\*/g, "").replace(/\\(.)/g, "$1");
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
    const spec = commandSpecs.find((s) => fullName(s) === name);
    if (!spec) return { ok: false, error: `There's no /${name} here.` };
    if (spec.site === "named" && !caller.userId) {
      return { ok: false, error: `Open your /join link from Discord to use /${name}.` };
    }
    const args = checkArgs(spec, raw);
    if (typeof args === "string") return { ok: false, error: args };
    if (spec.lookup && !takeLookup(caller.userId!)) {
      return { ok: false, error: `Slow down: ${LOOKUPS_PER_MINUTE} searches a minute.` };
    }
    const ctx = {
      session: caller.session,
      ...(caller.name ? { name: caller.name } : {}),
      ...(caller.userId ? { userId: caller.userId } : {}),
      defer: async () => {},
    };
    const run = (): Promise<CommandResult> => Promise.resolve(spec.run(ctx, args));
    const outcome = await (spec.lookup ? oneAtATime(run) : run());
    if ("error" in outcome) return { ok: false, error: plainText(outcome.error) };
    if ("message" in outcome) return { ok: true, text: plainText(outcome.message) };
    return { ok: true, text: plainText(capitalize(describe(outcome.action))) };
  },
};
