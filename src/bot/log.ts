// The action log: one small line per thing that happened, posted in the live
// player's channel just above the player. Slash commands answer with their own
// line (their actions arrive silent); this covers buttons, the site and
// automatic events. Quick repeats by the same person replace the last line
// with one that stacks them.
import type { Message, SendableChannels } from "discord.js";
import { logger } from "../logger.js";
import { type LastAction, onAction, type Session } from "../watchtogether/session.js";
import { lineText, merges, type Stack, stack } from "./lines.js";
import { followLogLine, livePlayer } from "./player.js";

interface Line extends Stack {
  message: Message;
}

const lastLines = new Map<string, Line>();
const chains = new Map<string, Promise<unknown>>();
const noPings = { parse: [] };

/** True when nothing but the live player was posted after `message`. */
async function onlyPlayerAfter(roomId: string, message: Message): Promise<boolean> {
  if (!message.channel.isSendable()) return false;
  const newer = await message.channel.messages.fetch({ after: message.id, limit: 5 }).catch(() => undefined);
  if (!newer) return false;
  const playerId = livePlayer(roomId)?.id;
  return newer.every((m) => m.id === playerId);
}

/**
 * Posts a line, or merges it into the last one: the stacked line is posted new
 * and the old one deleted (never edited, so Discord shows no "(edited)").
 * Resolves true, since a line was always posted.
 */
async function write(roomId: string, channel: SendableChannels, action: LastAction): Promise<boolean> {
  const previous = lastLines.get(roomId);
  const merged =
    merges(previous, action) &&
    previous.message.channelId === channel.id &&
    (await onlyPlayerAfter(roomId, previous.message))
      ? previous
      : undefined;

  const line = stack(action, merged);
  const message = await channel.send({ content: lineText(line.action, line.titles), allowedMentions: noPings });
  lastLines.set(roomId, { ...line, message });
  if (merged) await merged.message.delete().catch(() => undefined);
  return true;
}

function logAction(session: Session, action: LastAction): void {
  const roomId = session.id;
  const channel = livePlayer(roomId)?.channel;
  if (!channel?.isSendable()) return; // no player yet → nowhere to log
  // One line at a time per room, so merges see the line before them.
  const posted = (chains.get(roomId) ?? Promise.resolve())
    .then(() => write(roomId, channel, action))
    .catch((err: unknown) => {
      logger.warn({ err, roomId }, "failed to write action log line");
      return false;
    });
  chains.set(roomId, posted);
  // Same tick as the session change, so the player moves once, below the line.
  void followLogLine(session, posted);
}

/** The room closed: forget its last line. */
export function forgetLog(roomId: string): void {
  lastLines.delete(roomId);
  chains.delete(roomId);
}

/** Starts posting a log line for every action that isn't silent. */
export function startActionLog(): () => void {
  return onAction((session, action, silent) => {
    if (!silent) logAction(session, action);
  });
}
