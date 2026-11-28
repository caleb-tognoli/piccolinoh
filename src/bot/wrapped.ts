// /wrapped: a calendar month, quarter or year of this channel's music (or the
// whole server's), posted for everyone with a link to the story on the site.
import { type AutocompleteInteraction, SlashCommandBuilder } from "discord.js";
import { config } from "../config.js";
import { type CalendarPeriod, periodContaining, periodFromKey } from "../watchtogether/calendar.js";
import { sessionsForGuild } from "../watchtogether/store.js";
import { wrapped, wrappedIsEmpty, wrappedOpen, wrappedPeriods, type WrappedScope } from "../watchtogether/wrapped.js";
import { signWrappedLink, wrappedUrl } from "../wrappedLink.js";
import { type Command, ephemeral } from "./commands.js";
import { wrappedView } from "./views.js";

const AUTOCOMPLETE_LIMIT = 25;
const UNAVAILABLE = "Wrapped isn't available right now.";

/** A period typed or picked: a key ("2026-11") or a label ("november 2026"), from the ones offered. */
export function choosePeriod(input: string | null, offered: CalendarPeriod[], zone: string, nowMs = Date.now()): CalendarPeriod | null {
  const typed = input?.trim();
  if (!typed) return periodContaining("month", nowMs, zone);
  return periodFromKey(typed, zone) ?? offered.find((p) => p.label.toLowerCase() === typed.toLowerCase()) ?? null;
}

/** Choices for what's typed: periods that have plays, newest first, those starting with it first. */
export function periodChoices(offered: CalendarPeriod[], typed: string, nowMs = Date.now()): { name: string; value: string }[] {
  const t = typed.trim().toLowerCase();
  const matches = (p: CalendarPeriod) => p.label.toLowerCase().includes(t) || p.key.toLowerCase().includes(t);
  const starts = (p: CalendarPeriod) => p.label.toLowerCase().startsWith(t) || p.key.toLowerCase().startsWith(t);
  return offered
    .filter(matches)
    .sort((a, b) => Number(!starts(a)) - Number(!starts(b)))
    .slice(0, AUTOCOMPLETE_LIMIT)
    .map((p) => ({ name: nowMs < p.end ? `${p.label} (so far)` : p.label, value: p.key }));
}

function channelScope(guildId: string, channelId: string): WrappedScope | null {
  const room = sessionsForGuild(guildId).find((s) => s.channelId === channelId);
  return room ? { guildId, roomId: room.id } : null;
}

export const wrappedCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("wrapped")
    .setDescription("This channel's month, quarter or year in music, as a story on the site")
    .addStringOption((o) =>
      o.setName("period").setDescription("Which month, quarter or year (default: this month so far)").setAutocomplete(true),
    )
    .addBooleanOption((o) => o.setName("server").setDescription("The whole server's instead of this channel's")),

  async execute(interaction, session) {
    if (!wrappedOpen()) return interaction.reply(ephemeral(UNAVAILABLE));
    const zone = config.STATS_TIMEZONE;
    const serverWide = interaction.options.getBoolean("server") ?? false;
    const scope: WrappedScope = serverWide ? { guildId: interaction.guildId } : { guildId: interaction.guildId, roomId: session.id };
    const period = choosePeriod(interaction.options.getString("period"), wrappedPeriods(scope, zone), zone);
    if (!period) return interaction.reply(ephemeral("Pick a period from the list, or type one like `2026-11`, `2026-Q4` or `2026`."));

    const w = wrapped(scope, period, zone);
    const channelName = interaction.channel?.name;
    const where = serverWide ? interaction.guild.name : channelName ? `#${channelName}` : "this channel";
    const token = wrappedIsEmpty(w)
      ? undefined
      : signWrappedLink({
          guildId: interaction.guildId,
          ...(serverWide ? {} : { roomId: session.id }),
          period: period.key,
          guildName: interaction.guild.name,
          ...(!serverWide && channelName ? { channelName } : {}),
        });
    return interaction.reply({
      ...wrappedView(w, where, token && wrappedUrl(token), zone),
      allowedMentions: { parse: [] },
    });
  },

  async autocomplete(interaction: AutocompleteInteraction<"cached">) {
    if (!wrappedOpen()) return interaction.respond([]);
    const serverWide = interaction.options.getBoolean("server") ?? false;
    const scope = serverWide ? { guildId: interaction.guildId } : channelScope(interaction.guildId, interaction.channelId);
    const offered = scope ? wrappedPeriods(scope, config.STATS_TIMEZONE) : [];
    return interaction.respond(periodChoices(offered, interaction.options.getFocused()));
  },
};
