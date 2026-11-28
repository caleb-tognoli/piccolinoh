import { logger } from "../logger.js";
import { emitAction, type LastAction, notifySessionChange, type PlayedTrack, plainTrack, type Session, type Track, type TrackEnd } from "./session.js";
import { info as mediaInfo, MAX_LEARNED_SEC, remember as rememberMedia, sourceOf } from "./media.js";
import { rememberQueue } from "./queueUndo.js";
import { type Actor, refusal } from "./rights.js";
import { advance, derivePosition, scheduleAdvance } from "./timeline.js";

export type ControlAction =
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "skip" }
  | { kind: "seek"; toSec: number }
  /** Jumps past the SponsorBlock segment starting at `startSec`, when the room is inside it. */
  | { kind: "skipSegment"; startSec: number }
  | { kind: "enqueue"; tracks: Track[]; /** Put the tracks at the front of the queue instead of the end. */ next?: boolean }
  | { kind: "remove"; index: number }
  | { kind: "restore"; videoId: string }
  | { kind: "reorder"; from: number; to: number }
  | { kind: "clear" }
  | { kind: "shuffle" }
  /** Replaces the queue with a past session's tracks (as they were then) and starts the first now. */
  | { kind: "relive"; tracks: Track[]; startMs: number }
  /** Puts back what the latest replay replaced, while it still can. */
  | { kind: "unrelive" };

/**
 * How far before a segment a skip still counts: the button a browser clicked
 * may have shown on a clock a little ahead of the server's.
 */
export const SEGMENT_SKIP_LEEWAY_SEC = 1;

/** How long a removed track can be put back with "restore". */
export const RESTORE_WINDOW_MS = 30_000;
const RESTORE_KEEP = 20;
/** How long a replay can be undone. */
export const RELIVE_UNDO_MS = 2 * 60_000;

/** Call after changing what is playing or where: bumps the epoch, re-arms the end-of-track timer. */
function timelineChanged(session: Session): void {
  session.epoch += 1;
  scheduleAdvance(session);
}

export interface ControlOptions {
  /** Display name of whoever did it, for the Discord action log. */
  by?: string;
  /** Their Discord user id: stamped on tracks they add and on plays they skip. */
  userId?: string;
  /** The caller reports the action itself, so the action log skips it. */
  silent?: boolean;
  /** Name for a multi-track enqueue (playlist / album). */
  label?: string;
  /** Replaces the action the change would report. */
  note?: LastAction;
  /** A deliberate repeat (/replay), so a duplicate isn't flagged. */
  repeat?: boolean;
  /** The guild playlist the tracks are queued from. */
  playlist?: { id: number; name: string };
  /**
   * Who is acting, for the DJ rules (rights.ts): a refused action does nothing.
   * Callers check `refusal` first to say why. Absent for the room's own actions.
   */
  actor?: Actor;
}

/** How a skip ends the current track, for the play log. */
function skipEnd(opts: ControlOptions): TrackEnd {
  if (opts.note?.kind === "autoSkip") return { how: "autoSkipped" };
  return { how: "skipped", ...(opts.userId ? { byUserId: opts.userId } : {}), ...(opts.by ? { by: opts.by } : {}) };
}

/**
 * A track as queued now: added by whoever is adding it (a re-add from history
 * included), and from a playlist only when queued from one now.
 */
function stamp(track: Track, opts: ControlOptions): Track {
  // History entries also carry how and when they played, which a queued track doesn't.
  // A replayed track queued again is just that track now.
  const { addedBy: _a, fromPlaylist: _f, end: _e, endedAtMs: _t, replay: _r, ...rest } = track as PlayedTrack;
  return {
    ...rest,
    ...knownLength(track),
    ...(opts.userId && opts.by ? { addedBy: { userId: opts.userId, name: opts.by } } : {}),
    ...(opts.playlist ? { fromPlaylist: opts.playlist } : {}),
  };
}

/** A length learned while playing, for a track whose lookup had none (media.ts). */
function knownLength(track: Track): { durationSec?: number } {
  if (track.durationSec > 0 || sourceOf(track.videoId) === "youtube") return {};
  const learned = mediaInfo(track.videoId)?.durationSec;
  return learned ? { durationSec: learned } : {};
}

/** Applies `action`; returns what happened for the action log, or undefined for no-ops. */
export function applyControl(
  session: Session,
  action: ControlAction,
  opts: ControlOptions = {},
): LastAction | undefined {
  if (refusal(session, action, opts.actor)) return undefined;
  const { current, queue } = session;
  const by = opts.by ? { by: opts.by } : {};
  let note: LastAction | undefined;
  switch (action.kind) {
    case "play":
      if (current?.pausedAtPositionSec == null) return;
      current.startedAtServerMs = Date.now() - current.pausedAtPositionSec * 1000;
      current.pausedAtPositionSec = undefined;
      timelineChanged(session);
      note = { kind: "play", ...by };
      break;
    case "pause":
      if (!current || current.pausedAtPositionSec != null) return;
      current.pausedAtPositionSec = derivePosition(session);
      timelineChanged(session);
      note = { kind: "pause", ...by };
      break;
    case "skip":
      if (!current && queue.length === 0) return;
      // With nothing playing (autoplay stopped), skipping starts the queue head.
      note = current ? { kind: "skip", title: current.title, ...by } : { kind: "start", title: queue[0]!.title, ...by };
      advance(session, true, skipEnd(opts));
      scheduleAdvance(session);
      break;
    case "seek": {
      if (!current) return;
      // A track whose length isn't known yet can be sought anywhere; its player stops at the end.
      const toSec = Math.max(0, current.durationSec > 0 ? Math.min(action.toSec, current.durationSec) : action.toSec);
      if (current.pausedAtPositionSec != null) current.pausedAtPositionSec = toSec;
      else current.startedAtServerMs = Date.now() - toSec * 1000;
      timelineChanged(session);
      note = { kind: "seek", title: current.title, toSec, ...by };
      break;
    }
    case "skipSegment": {
      const segment = current?.segments?.find((s) => s.startSec === action.startSec);
      if (!current || !segment) return;
      // A stale click (the room already moved on, or someone skipped it first) does nothing.
      const at = derivePosition(session);
      if (at < segment.startSec - SEGMENT_SKIP_LEEWAY_SEC || at >= segment.endSec) return;
      const toSec = current.durationSec > 0 ? Math.min(segment.endSec, current.durationSec) : segment.endSec;
      if (current.pausedAtPositionSec != null) current.pausedAtPositionSec = toSec;
      else current.startedAtServerMs = Date.now() - toSec * 1000;
      timelineChanged(session);
      note = { kind: "skipSegment", title: current.title, segment: segment.kind, ...by };
      break;
    }
    case "enqueue": {
      const tracks = action.tracks.map((t) => stamp(t, opts));
      if (tracks.length === 0) return;
      const startsNow = !current;
      const next = Boolean(action.next) && !startsNow;
      // Flag double-adds (still adding them: repeats can be on purpose).
      const queuedIndex = new Map(queue.map((t, i) => [t.videoId, i] as const).reverse());
      const isQueued = (t: Track) => t.videoId === current?.videoId || queuedIndex.has(t.videoId);
      const single = tracks.length === 1 ? tracks[0]! : undefined;
      const twin: { alsoAt?: number | "now"; alreadyQueued?: number } = opts.repeat
        ? {}
        : single
        ? single.videoId === current?.videoId
          ? { alsoAt: "now" }
          : queuedIndex.has(single.videoId)
            ? { alsoAt: queuedIndex.get(single.videoId)! + (next ? 2 : 1) }
            : {}
        : tracks.some(isQueued)
          ? { alreadyQueued: tracks.filter(isQueued).length }
          : {};
      if (next) queue.unshift(...tracks);
      else queue.push(...tracks);
      note = {
        kind: "enqueue",
        title: tracks.length > 1 ? (opts.label ?? "") : tracks[0]!.title,
        count: tracks.length,
        ...(startsNow ? {} : { position: next ? 1 : queue.length - tracks.length + 1 }),
        ...(next ? { next: true } : {}),
        ...(tracks.length === 1 && tracks[0]!.startSec ? { fromSec: tracks[0]!.startSec } : {}),
        ...twin,
        ...by,
      };
      if (startsNow) {
        advance(session);
        scheduleAdvance(session);
      }
      break;
    }
    case "remove": {
      if (action.index >= queue.length) return;
      const [track] = queue.splice(action.index, 1);
      session.recentlyRemoved.push({ track: track!, index: action.index, removedAtMs: Date.now() });
      session.recentlyRemoved.splice(0, session.recentlyRemoved.length - RESTORE_KEEP);
      note = { kind: "remove", title: track!.title, ...by };
      break;
    }
    case "restore": {
      // Only puts back what was removed lately, so browsers still can't add arbitrary videos.
      const cutoff = Date.now() - RESTORE_WINDOW_MS;
      session.recentlyRemoved = session.recentlyRemoved.filter((r) => r.removedAtMs >= cutoff);
      const at = session.recentlyRemoved.map((r) => r.track.videoId).lastIndexOf(action.videoId);
      if (at === -1) return;
      const [removed] = session.recentlyRemoved.splice(at, 1);
      queue.splice(Math.min(removed!.index, queue.length), 0, removed!.track);
      note = { kind: "restore", title: removed!.track.title, ...by };
      break;
    }
    case "reorder": {
      const { from, to } = action;
      if (from === to || from >= queue.length || to >= queue.length) return;
      const [track] = queue.splice(from, 1);
      queue.splice(to, 0, track!);
      note = { kind: "reorder", title: track!.title, to: to + 1, ...by };
      break;
    }
    case "clear":
      if (queue.length === 0) return;
      note = { kind: "clear", count: queue.length, ...by };
      rememberQueue(session, "clear");
      queue.length = 0;
      break;
    case "relive": {
      if (action.tracks.length === 0) return;
      session.replaced = {
        ...(current ? { current: { ...plainTrack(current), startSec: derivePosition(session) } } : {}),
        queue: [...queue],
        atMs: Date.now(),
      };
      note = {
        kind: "relive",
        startMs: action.startMs,
        count: action.tracks.length,
        replaced: queue.length + (current ? 1 : 0),
        ...by,
      };
      queue.splice(0, queue.length, ...action.tracks.map((t) => ({ ...t, ...knownLength(t) })));
      advance(session, true, skipEnd(opts));
      scheduleAdvance(session);
      break;
    }
    case "unrelive": {
      const replaced = session.replaced;
      if (!replaced || Date.now() - replaced.atMs > RELIVE_UNDO_MS) return;
      session.replaced = undefined;
      queue.splice(0, queue.length, ...(replaced.current ? [replaced.current] : []), ...replaced.queue);
      // What played before picks up where it was; with nothing playing before, playback stops.
      if (replaced.current || current) advance(session, Boolean(replaced.current), skipEnd(opts));
      scheduleAdvance(session);
      note = { kind: "unrelive", count: replaced.queue.length + (replaced.current ? 1 : 0), ...by };
      break;
    }
    case "shuffle":
      if (queue.length < 2) return;
      rememberQueue(session, "shuffle");
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [queue[i], queue[j]] = [queue[j]!, queue[i]!];
      }
      note = { kind: "shuffle", count: queue.length, ...by };
      break;
  }
  notifySessionChange(session);
  if (!note) return undefined;
  note = opts.note ?? note;
  emitAction(session, note, opts.silent);
  return note;
}

/** Turns autoplay on or off; undefined when it already was. */
export function setAutoplay(session: Session, enabled: boolean, opts: ControlOptions = {}): LastAction | undefined {
  if (session.autoplay === enabled || refusal(session, { kind: "autoplay" }, opts.actor)) return undefined;
  session.autoplay = enabled;
  const note: LastAction = { kind: "autoplay", enabled, ...(opts.by ? { by: opts.by } : {}) };
  notifySessionChange(session);
  emitAction(session, note, opts.silent);
  return note;
}

type LengthListener = (session: Session, videoId: string, durationSec: number) => void;
const lengthListeners = new Set<LengthListener>();

/** A track's length was learned from a browser (playlists and the play log keep it too). */
export function onLengthLearned(fn: LengthListener): () => void {
  lengthListeners.add(fn);
  return () => lengthListeners.delete(fn);
}

/**
 * A browser's player reports the length of the playing track, which its lookup
 * didn't know (a SoundCloud set's later tracks). The first sane report wins:
 * the track and its copies in the queue get it, and the room can now advance.
 */
export function learnLength(session: Session, videoId: string, durationSec: number): boolean {
  const { current } = session;
  if (current?.videoId !== videoId || current.durationSec > 0 || sourceOf(videoId) === "youtube") return false;
  if (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > MAX_LEARNED_SEC) return false;
  const sec = Math.round(durationSec * 1000) / 1000;
  // In place: the play log tracks the current track by identity.
  current.durationSec = sec;
  for (const track of session.queue) if (track.videoId === videoId && track.durationSec === 0) track.durationSec = sec;
  rememberMedia(videoId, { durationSec: sec });
  for (const fn of lengthListeners) fn(session, videoId, sec);
  scheduleAdvance(session);
  notifySessionChange(session);
  return true;
}

/** Skips the current video once a majority of clients report it can't be embedded. */
export function handlePlaybackError(
  session: Session,
  clientId: string,
  videoId: string,
  code: number,
): void {
  if (session.current?.videoId !== videoId) return;
  let reporters = session.errorTally.get(videoId);
  if (!reporters) {
    reporters = new Set();
    session.errorTally.set(videoId, reporters);
  }
  reporters.add(clientId);
  if (reporters.size <= session.clients.size / 2) return;
  logger.info(
    { videoId, code, votes: reporters.size, clients: session.clients.size },
    "auto-skip: majority reported embed-disabled",
  );
  applyControl(session, { kind: "skip" }, { note: { kind: "autoSkip", title: session.current.title } });
}
