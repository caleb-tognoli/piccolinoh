// The member lookups behind signing in on the site and its DJ rules (src/watchtogether/members.ts):
// a fresh fetch of the member (the bot has no members intent, so cached ones
// don't follow role changes), kept for a minute, misses included, so the
// start page's refreshes don't hammer Discord.
import { ChannelType, type Client, type GuildMember, PermissionFlagsBits } from "discord.js";
import { logger } from "../logger.js";
import type { MemberService, Membership } from "../watchtogether/members.js";

const CACHE_MS = 60_000;
const CACHE_MAX = 2_000;

export function botMembers(client: Client): MemberService {
  const cache = new Map<string, { at: number; value: Promise<Membership | null> }>();

  async function lookup(guildId: string, userId: string): Promise<Membership | null> {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return null;
    let member: GuildMember;
    try {
      member = await guild.members.fetch({ user: userId, force: true });
    } catch {
      return null; // not in the server (Unknown Member), or Discord is unreachable
    }
    const views = new Map<string, Promise<boolean>>();
    return {
      name: member.displayName,
      guildName: guild.name,
      roleIds: [...member.roles.cache.keys()],
      admin: member.permissions.has(PermissionFlagsBits.ManageGuild),
      canView(channelId) {
        let view = views.get(channelId);
        if (!view) views.set(channelId, (view = canView(member, channelId)));
        return view;
      },
    };
  }

  async function canView(member: GuildMember, channelId: string): Promise<boolean> {
    try {
      const channel = member.guild.channels.cache.get(channelId) ?? (await client.channels.fetch(channelId));
      if (!channel || channel.isDMBased() || channel.guildId !== member.guild.id) return false;
      const perms = channel.permissionsFor(member);
      if (!perms?.has(PermissionFlagsBits.ViewChannel)) return false;
      if (channel.type !== ChannelType.PrivateThread || perms.has(PermissionFlagsBits.ManageThreads)) return true;
      return Boolean(await channel.members.fetch({ member: member.id }).catch(() => null));
    } catch (err) {
      logger.warn({ err, channelId }, "sign-in: couldn't check a channel");
      return false;
    }
  }

  return {
    roles(guildId) {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return [];
      return [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name }));
    },
    member(guildId, userId) {
      const key = `${guildId}:${userId}`;
      const now = Date.now();
      const hit = cache.get(key);
      if (hit && now - hit.at < CACHE_MS) return hit.value;
      if (cache.size >= CACHE_MAX) {
        for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
        if (cache.size >= CACHE_MAX) cache.clear();
      }
      const value = lookup(guildId, userId);
      cache.set(key, { at: now, value });
      return value;
    },
  };
}
