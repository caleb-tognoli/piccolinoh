import {
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type SlashCommandSubcommandBuilder,
} from "discord.js";
import { config } from "../config.js";
import { signJoinToken } from "../joinToken.js";
import type { ControlOptions } from "../watchtogether/control.js";
import type { Actor } from "../watchtogether/rights.js";
import { getSettings } from "../watchtogether/settings.js";
import type { LastAction, Person, Session } from "../watchtogether/session.js";
import { type Args, type CommandResult, type CommandSpec, commandSpecs } from "./commandSpecs.js";
import { adoptPlayer, postPlayer } from "./player.js";
import {
  historyView,
  joinView,
  logLine,
  describe,
  playerView,
  queueView,
} from "./views.js";

export { type Outcome, pause, resume, seek, skip, noThrowbacks } from "./commandSpecs.js";

type Interaction = ChatInputCommandInteraction<"cached">;

export interface Command {
  data: Pick<SlashCommandBuilder, "name" | "toJSON">;
  execute(interaction: Interaction, session: Session): Promise<unknown>;
  autocomplete?(interaction: AutocompleteInteraction<"cached">): Promise<unknown>;
}

const noPings = { parse: [] };

export function ephemeral(content: string) {
  return { content, flags: MessageFlags.Ephemeral } as const;
}

export function joinReply(session: Session, { userId, name }: Person, guildName?: string) {
  const token = signJoinToken({ sid: session.id, gid: session.guildId, dn: name, uid: userId, ...(guildName ? { gn: guildName } : {}) });
  const url = `${config.PUBLIC_BASE_URL.replace(/\/$/, "")}/#${session.id}&t=${token}`;
  return { ...joinView(url, name), flags: MessageFlags.Ephemeral } as const;
}

export function queueReply(session: Session) {
  return { ...queueView(session, 0), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral } as const;
}

/** Whether the bot may post plain messages in the interaction's channel. */
function canPost(interaction: Interaction): boolean {
  const channel = interaction.channel;
  if (!channel?.isSendable()) return false;
  const send = channel.isThread() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
  return interaction.appPermissions.has([PermissionFlagsBits.ViewChannel, send]);
}

/**
 * Re-posts the player at the bottom of the channel once `reply` has landed.
 * When the bot can't post there, the player becomes a follow-up to the
 * command instead. Call it in the same tick as the change.
 */
export async function playerBelow(interaction: Interaction, session: Session, reply: Promise<unknown>): Promise<unknown> {
  const channel = interaction.channel;
  const posted = channel?.isSendable() && canPost(interaction) ? postPlayer(channel, session, reply) : undefined;
  await reply;
  if (posted && (await posted)) return undefined;
  adoptPlayer(await interaction.followUp(playerView(session)), session);
  return undefined;
}

/** A command's reply is its log line; Discord's "X used /cmd" header says who. */
export function lineReply(action: LastAction) {
  return { content: logLine(describe(action)), allowedMentions: noPings };
}

/** Whoever clicked or ran a command, as a Person. */
export function person(interaction: { member: { displayName: string }; user: { id: string } }): Person {
  return { userId: interaction.user.id, name: interaction.member.displayName };
}

/** Whoever ran a command or clicked, to the DJ rules: their roles and permissions come with the interaction. */
export function actorOf(interaction: Interaction | ButtonInteraction<"cached">): Actor {
  const admin = interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild);
  const role = getSettings(interaction.guildId).djRoleId;
  return { userId: interaction.user.id, dj: admin || (role !== undefined && interaction.member.roles.cache.has(role)), admin };
}

/** Control options naming whoever did it: their name for the log, their id for the play log, and who they are to the DJ rules. */
export function who(interaction: Interaction | ButtonInteraction<"cached">): ControlOptions {
  return { by: interaction.member.displayName, userId: interaction.user.id, actor: actorOf(interaction) };
}

/** /np: just the player, moved to the bottom of the channel. */
async function showPlayer(interaction: Interaction, session: Session): Promise<unknown> {
  const channel = interaction.channel;
  if (channel?.isSendable() && canPost(interaction)) {
    const posted = postPlayer(channel, session);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (await posted) return interaction.deleteReply().catch(() => {});
    return interaction.editReply("Couldn't post the player in this channel.");
  }
  await interaction.deferReply();
  adoptPlayer(await interaction.editReply(playerView(session)), session);
  return undefined;
}

function slash(name: string, description: string): SlashCommandBuilder {
  return new SlashCommandBuilder().setName(name).setDescription(description);
}

/** Reads a slash command's options as a shared command's arguments. */
function argsOf(interaction: Interaction, spec: CommandSpec): Args {
  const args: Args = {};
  for (const opt of spec.options) {
    const value =
      opt.type === "integer"
        ? interaction.options.getInteger(opt.name)
        : opt.type === "boolean"
          ? interaction.options.getBoolean(opt.name)
          : interaction.options.getString(opt.name);
    if (value !== null && value !== undefined) args[opt.name] = value;
  }
  return args;
}

/**
 * Runs a shared command for a slash command: errors and messages answer
 * privately; an action's reply is its log line, followed by the player. Slow
 * commands defer first (privately when their answer will be private).
 */
export async function runSpec(interaction: Interaction, session: Session, spec: CommandSpec): Promise<unknown> {
  let deferred = false;
  const outcome: CommandResult = await spec.run(
    {
      session,
      name: interaction.member.displayName,
      userId: interaction.user.id,
      actor: actorOf(interaction),
      silent: true,
      defer: async (opts) => {
        if (deferred) return;
        deferred = true;
        await interaction.deferReply(opts?.private ? { flags: MessageFlags.Ephemeral } : {});
      },
    },
    argsOf(interaction, spec),
  );
  if ("action" in outcome) {
    const reply = deferred ? interaction.editReply(lineReply(outcome.action)) : interaction.reply(lineReply(outcome.action));
    return playerBelow(interaction, session, reply);
  }
  const text = "error" in outcome ? outcome.error : outcome.message;
  if (!deferred) return interaction.reply(ephemeral(text));
  if ("message" in outcome) return interaction.editReply(text);
  // A public deferred reply can't turn private: drop it and answer privately.
  await interaction.deleteReply().catch(() => {});
  return interaction.followUp(ephemeral(text));
}

type Options = Pick<SlashCommandBuilder, "addStringOption" | "addIntegerOption" | "addBooleanOption">;

/** Adds a shared command's options to a slash command or subcommand. */
export function addOptions<T extends Options | SlashCommandSubcommandBuilder>(builder: T, spec: CommandSpec): T {
  for (const opt of spec.options) {
    if (opt.type === "string") {
      builder.addStringOption((o) => {
        o.setName(opt.name).setDescription(opt.description).setRequired(Boolean(opt.required));
        if (opt.maxLength) o.setMaxLength(opt.maxLength);
        if (opt.choices) o.addChoices(...opt.choices);
        if (opt.autocomplete || opt.loadChoices) o.setAutocomplete(true);
        return o;
      });
    } else if (opt.type === "integer") {
      builder.addIntegerOption((o) => {
        o.setName(opt.name).setDescription(opt.description).setRequired(Boolean(opt.required));
        if (opt.min !== undefined) o.setMinValue(opt.min);
        if (opt.max !== undefined) o.setMaxValue(opt.max);
        return o;
      });
    } else {
      builder.addBooleanOption((o) => o.setName(opt.name).setDescription(opt.description).setRequired(Boolean(opt.required)));
    }
  }
  return builder;
}

/**
 * A top-level shared command's slash command: name, description and options.
 * Commands with their own Discord reply (/wrapped, /relive) build theirs here too.
 */
export function sharedSlash(name: string): SlashCommandBuilder {
  const spec = commandSpecs.find((s) => s.name === name && !s.group)!;
  return addOptions(slash(spec.name, spec.description), spec);
}

/** A top-level shared command as a slash command. */
function fromSpec(name: string): Command {
  const spec = commandSpecs.find((s) => s.name === name && !s.group)!;
  return {
    data: sharedSlash(name),
    execute: (interaction, session) => runSpec(interaction, session, spec),
  };
}

export const commands: Command[] = [
  {
    data: slash("join", "Get your personal link to this server's watch session"),
    execute: (interaction, session) => interaction.reply(joinReply(session, person(interaction), interaction.guild?.name)),
  },
  ...["play", "playnext", "thisis", "throwback", "pause", "resume", "skip", "seek"].map(fromSpec),
  {
    data: slash("np", "Move the player to the bottom of this channel"),
    execute: (interaction, session) => showPlayer(interaction, session),
  },
  {
    data: slash("queue", "Show and edit the queue (only you see it)"),
    execute: (interaction, session) => interaction.reply(queueReply(session)),
  },
  {
    data: slash("history", "Show recently played videos (only you see it)"),
    execute: (interaction, session) =>
      interaction.reply({ ...historyView(session, 0), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }),
  },
  ...["replay", "remove", "move", "clear", "shuffle", "autoplay", "privacy"].map(fromSpec),
];
