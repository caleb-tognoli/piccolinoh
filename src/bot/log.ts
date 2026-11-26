// The action log: one small line per thing that happened, posted in the live
// player's channel just above the player. Slash commands answer with their own
// line (their actions arrive silent); this covers buttons, the site and
// automatic events. Quick repeats by the same person edit the last line
// instead of posting a new one.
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

/** Posts or merges a line; resolves true when a new line was posted. */
async function write(roomId: string, channel: SendableChannels, action: LastAction): Promise<boolean> {
  const previous = lastLines.get(roomId);
  if (
    merges(previous, action) &&
    previous.message.channelId === channel.id &&
    (await onlyPlayerAfter(roomId, previous.message))
  ) {
    const next = stack(action, previous);
    const edited = await previous.message
      .edit({ content: lineText(next.action, next.titles), allowedMentions: noPings })
      .then(() => true)
      .catch(() => false);
    if (edited) {
      Object.assign(previous, next);
      return false;
    }
  }

  const line = stack(action);
  const message = await channel.send({ content: lineText(line.action, line.titles), allowedMentions: noPings });
  lastLines.set(roomId, { ...line, message });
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
