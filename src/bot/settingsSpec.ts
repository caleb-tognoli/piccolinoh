// /settings: a server's own time zone, DJ role and what guests on the site may
// do (src/watchtogether/settings.ts). Anyone may look; changing them takes
// Manage Server. Shared with the site's command box like the other commands;
// a change is posted for the room like any other action.
import { config, isTimeZone } from "../config.js";
import type { CommandChoice } from "../watchtogether/commandService.js";
import { guildRoles } from "../watchtogether/members.js";
import { emitAction, type LastAction } from "../watchtogether/session.js";
import { type GuestLevel, type GuildSettings, getSettings, type SettingsChange, updateSettings, zoneFor } from "../watchtogether/settings.js";
import type { CommandContext, CommandResult, CommandSpec } from "./commandSpecs.js";
import { esc } from "./views.js";

/** What resets an option to its default. */
const NONE = /^(none|default|reset|off)$/i;
const AUTOCOMPLETE_LIMIT = 25;

export const GUEST_CHOICES: { name: string; value: GuestLevel }[] = [
  { name: "Use the controls", value: "control" },
  { name: "Only watch", value: "view" },
];

export const NO_DJ_ROLE: CommandChoice = { name: "None: anyone may skip, seek, clear and shuffle", value: "none" };

/** Every zone this host knows, by its canonical name. */
let zones: string[] | undefined;
function allZones(): string[] {
  zones ??= ["UTC", ...Intl.supportedValuesOf("timeZone").filter((z) => z !== "UTC")];
  return zones;
}

/** `typed` as a canonical zone ("europe/paris" → "Europe/Paris"), or null. */
export function canonicalZone(typed: string): string | null {
  const zone = typed.trim().replace(/ +/g, "_");
  if (!zone || !isTimeZone(zone)) return null;
  return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
}

/** Zones matching what's typed, those starting with it first ("paris" finds Europe/Paris). */
export function zoneChoices(typed: string): CommandChoice[] {
  const t = typed.trim().toLowerCase().replace(/ +/g, "_");
  const city = (z: string) => z.slice(z.lastIndexOf("/") + 1).toLowerCase();
  const found = allZones()
    .filter((z) => z.toLowerCase().includes(t))
    .sort((a, b) => Number(!(city(a).startsWith(t) || a.toLowerCase().startsWith(t))) - Number(!(city(b).startsWith(t) || b.toLowerCase().startsWith(t))));
  const reset = { name: `Default (${config.STATS_TIMEZONE})`, value: "default" };
  return [...("default".startsWith(t) ? [reset] : []), ...found.map((z) => ({ name: z.replace(/_/g, " "), value: z }))].slice(0, AUTOCOMPLETE_LIMIT);
}

/** The roles a DJ role can be, matching what's typed (all of them when nothing is), after "None". */
export function roleChoices(guildId: string, typed = ""): CommandChoice[] {
  const t = typed.trim().toLowerCase();
  const roles = guildRoles(guildId)
    .filter((r) => r.name.toLowerCase().includes(t))
    .map((r) => ({ name: r.name, value: r.id }));
  return ["none", "nobody"].some((w) => w.startsWith(t)) || !t ? [NO_DJ_ROLE, ...roles] : roles;
}

function roleName(guildId: string, roleId: string): string {
  return guildRoles(guildId).find((r) => r.id === roleId)?.name ?? "a deleted role";
}

function guestsText(level: GuestLevel): string {
  return level === "view" ? "guests can only watch" : "guests can use the controls";
}

/** "Time zone: **Europe/Paris**" and so on, privately, for /settings with nothing filled in. */
function summary(guildId: string, settings: GuildSettings): string {
  const zone = settings.timeZone ? `**${settings.timeZone}**` : `**${config.STATS_TIMEZONE}** (the default)`;
  const dj = settings.djRoleId
    ? `**${esc(roleName(guildId, settings.djRoleId))}**: only that role and people with Manage Server can skip others' tracks, seek, clear, shuffle, replay past sessions or turn autoplay on or off`
    : "none, so anyone can do anything";
  const guests = settings.guests === "view" ? "can only watch" : `can use the controls${settings.djRoleId ? " that aren't for DJs" : ""}`;
  return [
    "**This server's settings**",
    `Time zone for stats and Wrapped: ${zone}`,
    `DJ role: ${dj}`,
    `Guests on the site (no Discord sign-in): ${guests}`,
    "People with Manage Server change them with `/settings`.",
  ].join("\n");
}

const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

function run(ctx: CommandContext, args: Record<string, unknown>): CommandResult {
  const { guildId } = ctx.session;
  const timeZone = str(args.timezone);
  const role = str(args.dj_role);
  const guests = str(args.guests) as GuestLevel | undefined;
  const before = getSettings(guildId);
  if (timeZone === undefined && role === undefined && guests === undefined) return { message: summary(guildId, before) };
  if (!ctx.actor?.admin) return { error: "Only people with Manage Server can change this server's settings." };

  const change: SettingsChange = {};
  if (timeZone !== undefined) {
    if (NONE.test(timeZone.trim())) change.timeZone = null;
    else {
      const zone = canonicalZone(timeZone);
      if (!zone) return { error: `\`${esc(timeZone)}\` isn't a time zone. Pick one from the list, like \`Europe/Paris\`.` };
      change.timeZone = zone;
    }
  }
  if (role !== undefined) {
    if (NONE.test(role.trim()) || role === "nobody") change.djRoleId = null;
    else {
      const t = role.trim().replace(/^@/, "").toLowerCase();
      const found = guildRoles(guildId).find((r) => r.id === role || r.name.toLowerCase() === t);
      if (!found) return { error: `There's no role \`${esc(role)}\` here. Pick one from the list, or none.` };
      change.djRoleId = found.id;
    }
  }
  if (guests !== undefined) change.guests = guests;

  const after = updateSettings(guildId, change, ctx.userId);
  const changes: string[] = [];
  if (after.timeZone !== before.timeZone) changes.push(`time zone **${zoneFor(guildId)}**${after.timeZone ? "" : " (the default)"}`);
  if (after.djRoleId !== before.djRoleId) {
    changes.push(after.djRoleId ? `DJ role **${esc(roleName(guildId, after.djRoleId))}**` : "no DJ role");
  }
  if (after.guests !== before.guests) changes.push(guestsText(after.guests));
  if (changes.length === 0) return { error: "Those are the settings already." };
  const action: LastAction = { kind: "settings", changes, ...(ctx.name ? { by: ctx.name } : {}) };
  emitAction(ctx.session, action, ctx.silent);
  return { action };
}

export const settingsSpec: CommandSpec = {
  name: "settings",
  description: "See or change this server's time zone, DJ role and what guests may do",
  options: [
    {
      name: "timezone",
      description: "Where stats and Wrapped start their days, like Europe/Paris (or default)",
      type: "string",
      maxLength: 64,
      autocomplete: "timezone",
    },
    { name: "dj_role", description: "Only this role may skip others' tracks, seek, clear or shuffle (or none)", type: "string", loadChoices: true },
    { name: "guests", description: "What people on the site without Discord may do", type: "string", choices: GUEST_CHOICES },
  ],
  site: "named",
  run,
  choices: (ctx, option) => (option === "dj_role" ? roleChoices(ctx.session.guildId) : []),
};
