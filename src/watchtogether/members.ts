// Who a signed-in person is in a server, from the Discord bot: their nickname
// there and which of its channels they can see. The bot hands this in at
// startup (src/bot/index.ts); without it nobody can sign in to a room.

export interface Membership {
  /** Their display name in the server (nickname, else global name). */
  name: string;
  guildName: string;
  /** Their roles in the server. */
  roleIds: string[];
  /** Has Manage Server (or Administrator). */
  admin: boolean;
  /** Whether they may see this text channel or thread (View Channel; a private thread also needs them in it). */
  canView(channelId: string): Promise<boolean>;
}

export interface GuildRole {
  id: string;
  name: string;
}

export interface MemberService {
  /** Null when they aren't in the server (or the bot isn't). */
  member(guildId: string, userId: string): Promise<Membership | null>;
  /** The server's roles a DJ role can be, highest first (not @everyone, not bots' own). */
  roles?(guildId: string): GuildRole[];
}

let service: MemberService | undefined;

export function setMemberService(s: MemberService | undefined): void {
  service = s;
}

/** The roles a server's DJ role can be; none when the bot doesn't know the server. */
export function guildRoles(guildId: string): GuildRole[] {
  return service?.roles?.(guildId) ?? [];
}

export async function membership(guildId: string, userId: string): Promise<Membership | null> {
  return service ? service.member(guildId, userId) : null;
}
