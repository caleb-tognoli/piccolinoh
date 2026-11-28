// /relive: replays a past listening session of this server. Its tracks replace
// the queue in their original order; the reply is the log line with an Undo
// button that puts the old queue back for a while.
import {
  ActionRowBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  ButtonBuilder,
  ButtonStyle,
  SlashCommandBuilder,
} from "discord.js";
import { RELIVE_UNDO_MS } from "../watchtogether/control.js";
import { listPastSessions, type PastSession, pastSessionsOpen, relive, unrelive } from "../watchtogether/pastSessions.js";
import type { Session } from "../watchtogether/session.js";
import { type Command, ephemeral, lineReply, playerBelow, who } from "./commands.js";
import { describe, ID, logLine } from "./views.js";

type Click = ButtonInteraction<"cached">;

const AUTOCOMPLETE_LIMIT = 25;
/** Discord's limit on an autocomplete choice's name. */
const CHOICE_MAX = 100;
const UNAVAILABLE = "Past sessions aren't available right now.";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** "5 h ago", "yesterday", "3 days ago", "2 weeks ago", "4 months ago", "a year ago". */
export function ago(ms: number, nowMs = Date.now()): string {
  const diff = Math.max(0, nowMs - ms);
  const n = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (diff < DAY_MS) return `${Math.max(1, Math.floor(diff / HOUR_MS))} h ago`;
  const days = Math.floor(diff / DAY_MS);
  if (days === 1) return "yesterday";
  if (days < 14) return n(days, "day");
  if (days < 60) return n(Math.floor(days / 7), "week");
  if (days < 365) return n(Math.floor(days / 30), "month");
  const years = Math.floor(days / 365);
  return years === 1 ? "a year ago" : n(years, "year");
}

/** "45 min", "2 h 50", "3 h". */
export function span(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const rest = min % 60;
  return rest === 0 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ${String(rest).padStart(2, "0")}`;
}

/** "3 days ago · 34 tracks · 2 h 50 · opened with Title", cut to Discord's limit. */
export function choiceName(session: PastSession, nowMs = Date.now()): string {
  const name = `${ago(session.startMs, nowMs)} · ${session.tracks} tracks · ${span(session.endMs - session.startMs)} · opened with ${session.opener}`;
  return name.length <= CHOICE_MAX ? name : `${name.slice(0, CHOICE_MAX - 1)}…`;
}

/** Choices for what's typed: newest first, those whose opener matches. */
export function sessionChoices(sessions: PastSession[], typed: string, nowMs = Date.now()): { name: string; value: string }[] {
  const t = typed.trim().toLowerCase();
  return sessions
    .filter((s) => !t || choiceName(s, nowMs).toLowerCase().includes(t))
    .slice(0, AUTOCOMPLETE_LIMIT)
    .map((s) => ({ name: choiceName(s, nowMs), value: String(s.id) }));
}

function undoRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${ID.relive}:undo`).setLabel("↶ Undo").setStyle(ButtonStyle.Secondary),
  );
}

export const reliveCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("relive")
    .setDescription("Replay a past listening session of this server (replaces the queue)")
    .addStringOption((o) => o.setName("session").setDescription("Which session").setRequired(true).setAutocomplete(true)),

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
  const outcome = unrelive(session, { ...who(click), silent: true });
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
