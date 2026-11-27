// /stats: the server's stats from the play log, posted for everyone, or one
// person's, shown only to whoever asked. Period buttons switch a card in place.
import { type ButtonInteraction, MessageFlags, SlashCommandBuilder } from "discord.js";
import {
  DEFAULT_PERIOD,
  PERIOD_LABELS,
  PERIODS,
  type Period,
  personalStats,
  serverStats,
  statsOpen,
} from "../watchtogether/stats.js";
import { type Command, ephemeral } from "./commands.js";
import { statsView } from "./views.js";

type Click = ButtonInteraction<"cached">;

const UNAVAILABLE = "Stats aren't available right now.";
const noPings = { parse: [] };

function asPeriod(value: string | null | undefined): Period {
  return PERIODS.includes(value as Period) ? (value as Period) : DEFAULT_PERIOD;
}

function serverCard(guildId: string, period: Period) {
  return { ...statsView(serverStats(guildId, period)), allowedMentions: noPings };
}

function personalCard(guildId: string, userId: string, period: Period) {
  return { ...statsView(personalStats(guildId, userId, period)), allowedMentions: noPings };
}

export const statsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("stats")
    .setDescription("This server's listening stats, or someone's (only you see those)")
    .addUserOption((o) => o.setName("member").setDescription("Show this person's stats instead (yours: pick yourself)"))
    .addStringOption((o) =>
      o
        .setName("period")
        .setDescription(`How far back (default: ${PERIOD_LABELS[DEFAULT_PERIOD]})`)
        .addChoices(PERIODS.map((p) => ({ name: PERIOD_LABELS[p], value: p }))),
    ),
  execute(interaction) {
    if (!statsOpen()) return interaction.reply(ephemeral(UNAVAILABLE));
    const period = asPeriod(interaction.options.getString("period"));
    const member = interaction.options.getUser("member");
    if (member) {
      const card = personalCard(interaction.guildId, member.id, period);
      return interaction.reply({ ...card, flags: card.flags | MessageFlags.Ephemeral });
    }
    return interaction.reply(serverCard(interaction.guildId, period));
  },
};

/** `stats:p:<period>:<server|userId>` and `stats:me:<period>`. */
export function onStatsClick(click: Click, op: string, args: string[]): Promise<unknown> {
  if (!statsOpen()) return click.reply(ephemeral(UNAVAILABLE));
  const period = asPeriod(args[0]);
  if (op === "me") {
    const card = personalCard(click.guildId, click.user.id, period);
    return click.reply({ ...card, flags: card.flags | MessageFlags.Ephemeral });
  }
  if (op !== "p") return Promise.resolve();
  const target = args[1];
  if (!target) return Promise.resolve();
  return click.update(target === "server" ? serverCard(click.guildId, period) : personalCard(click.guildId, target, period));
}
