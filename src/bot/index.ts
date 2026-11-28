import { Client, Events, GatewayIntentBits, MessageFlags } from "discord.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { setOAuthClientId } from "../watchtogether/auth.js";
import { setMemberService } from "../watchtogether/members.js";
import { roleDeleted } from "../watchtogether/settings.js";
import { setNameSource } from "../watchtogether/stats.js";
import { closeRoom, forgetGuild, getOrCreateRoom, renameRoom, sessionsForGuild } from "../watchtogether/store.js";
import { setGuildNameSource } from "../watchtogether/wrappedLinks.js";
import { handleButton } from "./buttons.js";
import { commands as basics } from "./commands.js";
import { forgetLog, startActionLog } from "./log.js";
import { botMembers } from "./members.js";
import { forgetPlayer } from "./player.js";
import { playlistCommand } from "./playlists.js";
import { statsCommand } from "./stats.js";
import { reliveCommand } from "./relive.js";
import { settingsCommand } from "./settings.js";
import { wrappedCommand } from "./wrapped.js";

const commands = [...basics, playlistCommand, statsCommand, wrappedCommand, reliveCommand, settingsCommand];
/** How long the site waits on Discord for the names in its stats. */
const NAMES_TIMEOUT_MS = 5_000;
const byName = new Map(commands.map((c) => [c.data.name, c]));

export async function startBot(): Promise<Client> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  startActionLog();
  // Signing in on the site: who someone is in each server, and the OAuth app's id.
  setMemberService(botMembers(client));
  // The site's stats name people from the guild's members: cached ones, then
  // one batched fetch. People who left the server don't come back.
  setNameSource(async (guildId, userIds) => {
    const names = new Map<string, string>();
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return names;
    const missing = userIds.filter((id) => {
      const member = guild.members.cache.get(id);
      if (member) names.set(id, member.displayName);
      return !member;
    });
    if (missing.length > 0) {
      try {
        const fetched = await guild.members.fetch({ user: missing, time: NAMES_TIMEOUT_MS });
        for (const member of fetched.values()) names.set(member.id, member.displayName);
      } catch (err) {
        logger.warn({ err, guildId }, "stats: couldn't fetch member names");
      }
    }
    return names;
  });
  // Wrapped links made on the site carry the server's name, as /wrapped's do.
  setGuildNameSource((guildId) => client.guilds.cache.get(guildId)?.name);

  client.once(Events.ClientReady, async (c) => {
    setOAuthClientId(c.application.id);
    const data = commands.map((cmd) => cmd.data.toJSON());
    try {
      if (config.DISCORD_GUILD_ID) {
        // One server only: changes show up instantly, handy for development.
        const guild = await c.guilds.fetch(config.DISCORD_GUILD_ID);
        await guild.commands.set(data);
        logger.info(`logged in as ${c.user.tag}, ${data.length} command(s) in ${guild.name}`);
      } else {
        // Every server the bot is in. Discord can take a while to show new ones.
        await c.application.commands.set(data);
        await clearGuildCommands(c);
        logger.info(`logged in as ${c.user.tag}, ${data.length} global command(s), ${c.guilds.cache.size} server(s)`);
      }
    } catch (err) {
      logger.fatal({ err }, "failed to register slash commands");
      process.exit(1);
    }
  });

  // Kicked or the server was deleted (an outage is GuildUnavailable instead).
  client.on(Events.GuildDelete, (guild) => {
    for (const session of sessionsForGuild(guild.id)) forgetRoom(session.id);
    forgetGuild(guild.id);
    logger.info({ guildId: guild.id }, "left a server: rooms and playlists deleted");
  });

  // Each text channel (or thread) has its own room. A deleted one closes; its
  // plays stay in the server's stats.
  const channelGone = (channelId: string) => {
    const session = closeRoom(channelId);
    if (!session) return;
    forgetRoom(session.id);
    logger.info({ guildId: session.guildId, channelId, roomId: session.id }, "channel deleted: room closed");
  };
  client.on(Events.ChannelDelete, (channel) => {
    if (!channel.isDMBased()) channelGone(channel.id);
  });
  client.on(Events.ThreadDelete, (thread) => channelGone(thread.id));
  client.on(Events.ChannelUpdate, (_old, channel) => {
    if (!channel.isDMBased()) renameRoom(channel.id, channel.name);
  });
  client.on(Events.ThreadUpdate, (_old, thread) => renameRoom(thread.id, thread.name));
  // A deleted DJ role leaves the server without one, rather than with nobody able to skip.
  client.on(Events.GuildRoleDelete, (role) => roleDeleted(role.guild.id, role.id));

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inCachedGuild()) return;
    if (interaction.isAutocomplete()) {
      await byName
        .get(interaction.commandName)
        ?.autocomplete?.(interaction)
        .catch((err: unknown) => logger.warn({ err, interaction: interaction.commandName }, "autocomplete failed"));
      return;
    }
    if (!interaction.isChatInputCommand() && !interaction.isButton()) return;
    const session = getOrCreateRoom(interaction.guildId, interaction.channelId, interaction.channel?.name);
    const label = interaction.isButton() ? interaction.customId : interaction.commandName;

    try {
      if (interaction.isButton()) {
        await handleButton(interaction, session);
      } else {
        await byName.get(interaction.commandName)?.execute(interaction, session);
      }
    } catch (err) {
      logger.error({ err, interaction: label }, "interaction failed");
      const message = { content: "Something went wrong.", flags: MessageFlags.Ephemeral } as const;
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(message).catch(() => {});
      } else {
        await interaction.reply(message).catch(() => {});
      }
    }
  });

  await client.login(config.DISCORD_TOKEN);
  return client;
}

/**
 * Removes commands left over from running with DISCORD_GUILD_ID, which would
 * otherwise show up twice next to the global ones in those servers.
 */
async function clearGuildCommands(client: Client<true>): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    try {
      const existing = await guild.commands.fetch();
      if (existing.size === 0) continue;
      await guild.commands.set([]);
      logger.info(`removed ${existing.size} server-only command(s) from ${guild.name}`);
    } catch (err) {
      logger.warn({ err, guildId: guild.id }, "failed to clear server-only commands");
    }
  }
}

/** Lets go of a closed room's Discord-side state: its player and log line. */
function forgetRoom(roomId: string): void {
  forgetPlayer(roomId);
  forgetLog(roomId);
}
