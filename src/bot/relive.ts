// /relive: replays a past listening session of this server. Its tracks replace
// the queue in their original order; the reply is the log line with an Undo
// button that puts the old queue back for a while.
import {
  ActionRowBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import { RELIVE_UNDO_MS } from "../watchtogether/control.js";
import { listPastSessions, pastSessionsOpen, relive, unrelive } from "../watchtogether/pastSessions.js";
import { refusal } from "../watchtogether/rights.js";
import type { Session } from "../watchtogether/session.js";
import { RELIVE_UNAVAILABLE as UNAVAILABLE } from "./commandSpecs.js";
import { type Command, ephemeral, lineReply, playerBelow, sharedSlash, who } from "./commands.js";
import { sessionChoices } from "./pastSessionChoices.js";
import { describe, ID, logLine } from "./views.js";

export { ago, choiceName, sessionChoices, span } from "./pastSessionChoices.js";

type Click = ButtonInteraction<"cached">;

function undoRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${ID.relive}:undo`).setLabel("↶ Undo").setStyle(ButtonStyle.Secondary),
  );
}

export const reliveCommand: Command = {
  // Name, description and options are shared with the site's command box (commandSpecs.ts).
  data: sharedSlash("relive"),

  async execute(interaction, session) {
    if (!pastSessionsOpen()) return interaction.reply(ephemeral(UNAVAILABLE));
    const id = Number(interaction.options.getString("session", true));
    if (!Number.isInteger(id) || id < 1) return interaction.reply(ephemeral("Pick a session from the list."));
    await interaction.deferReply(); // names are looked up
    const outcome = await relive(session, id, { ...who(interaction), silent: true });
    if (typeof outcome === "string") {
      await interaction.deleteReply().catch(() => {});
      return interaction.followUp(ephemeral(outcome));
    }
    const reply = interaction.editReply({ ...lineReply(outcome), components: [undoRow()] });
    // The button goes once undoing can't work anymore.
    setTimeout(() => void interaction.editReply({ components: [] }).catch(() => {}), RELIVE_UNDO_MS).unref?.();
    return playerBelow(interaction, session, reply);
  },

  async autocomplete(interaction: AutocompleteInteraction<"cached">) {
    if (!pastSessionsOpen()) return interaction.respond([]);
    const { sessions } = listPastSessions(interaction.guildId, { limit: 200 });
    return interaction.respond(sessionChoices(sessions, interaction.options.getFocused()));
  },
};

/** The Undo button on a /relive reply. */
export async function onReliveClick(click: Click, session: Session, op: string): Promise<unknown> {
  if (op !== "undo") return undefined;
  const opts = who(click);
  // Someone who may not undo it gets told so; the button stays for those who may.
  const refused = refusal(session, { kind: "unrelive" }, opts.actor);
  if (refused) return click.reply(ephemeral(refused));
  const outcome = unrelive(session, { ...opts, silent: true });
  if (typeof outcome === "string") {
    await click.update({ components: [] });
    return click.followUp(ephemeral(outcome));
  }
  return click.update({
    content: `${click.message.content}\n${logLine(describe(outcome), click.member.displayName)}`,
    components: [],
    allowedMentions: { parse: [] },
  });
}
