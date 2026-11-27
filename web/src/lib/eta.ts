// When each queued track should start, for "in 14 min" on queue rows.
// Mirrors queueEtas in src/bot/views.ts.

interface Timed {
  durationSec: number;
  startSec?: number;
}

interface Room {
  current?: Timed & { startedAtServerMs: number; pausedAtPositionSec?: number };
  queue: Timed[];
  autoplay: boolean;
}

/**
 * Seconds from `nowMs` (server clock) until each queued track starts, or
 * undefined when that isn't predictable: nothing playing, paused, or autoplay
 * off. A track queued from a timestamp only plays from there.
 */
export function queueStarts(room: Room, nowMs: number): number[] | undefined {
  const { current, queue, autoplay } = room;
  if (!current || current.pausedAtPositionSec != null || !autoplay) return undefined;
  let at = Math.max(0, current.durationSec - (nowMs - current.startedAtServerMs) / 1000);
  return queue.map((track) => {
    const eta = at;
    at += Math.max(0, track.durationSec - (track.startSec ?? 0));
    return eta;
  });
}

/** 40 -> "in under a min", 840 -> "in 14 min", 4500 -> "in 1 h 15 min". */
export function startsIn(sec: number): string {
  const min = Math.round(sec / 60);
  if (min < 1) return "in under a min";
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}
