// Pauses a room nobody is watching, so the queue doesn't play out to an empty
// site, and resumes it when a browser comes back. Only a pause made here is
// resumed: once anyone touches playback, the room is theirs again.
import { applyControl } from "./control.js";
import { onSessionChange, type Session } from "./session.js";

/** How long a track may play with no browser in the room before it's paused. */
export const IDLE_PAUSE_MS = 5_000;

const timers = new WeakMap<Session, NodeJS.Timeout>();
/** Rooms taken out of the store: never paused or resumed again. */
const stopped = new WeakSet<Session>();
/** Rooms this module paused, with the epoch they were left at. */
const pausedAt = new WeakMap<Session, number>();

const playing = (session: Session) => session.current != null && session.current.pausedAtPositionSec == null;

/** Arms the pause timer while a track plays to an empty room, and disarms it otherwise. */
export function watchIdle(session: Session): void {
  if (stopped.has(session) || session.clients.size > 0 || !playing(session)) {
    clearTimeout(timers.get(session));
    timers.delete(session);
    return;
  }
  if (timers.has(session)) return;
  const timer = setTimeout(() => {
    timers.delete(session);
    if (session.clients.size > 0 || !playing(session)) return;
    applyControl(session, { kind: "pause" }, { note: { kind: "idlePause" } });
    pausedAt.set(session, session.epoch);
  }, IDLE_PAUSE_MS);
  timer.unref();
  timers.set(session, timer);
}

/** The room closed: drops its timer, and it's left alone from now on. */
export function stopIdle(session: Session): void {
  stopped.add(session);
  clearTimeout(timers.get(session));
  timers.delete(session);
  pausedAt.delete(session);
}

/** A browser joined: resumes the room if this module paused it and nobody has touched it since. */
export function browserJoined(session: Session): void {
  if (pausedAt.get(session) === session.epoch && session.current?.pausedAtPositionSec != null) {
    pausedAt.delete(session);
    applyControl(session, { kind: "play" }, { note: { kind: "idleResume" } });
  }
  watchIdle(session);
}

onSessionChange((session) => {
  // Any play, pause, seek or track change since the automatic pause makes it a person's.
  if (pausedAt.has(session) && pausedAt.get(session) !== session.epoch) pausedAt.delete(session);
  watchIdle(session);
});
