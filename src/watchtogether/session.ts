import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";

export interface Track {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  /** Where this queue entry starts playing (a link's ?t=); dropped once it plays. */
  startSec?: number;
  /** Who queued it (always someone in Discord: browsers can't add tracks). */
  addedBy?: Person;
  /** The guild playlist it was queued from, as named then. */
  fromPlaylist?: { id: number; name: string };
  /** Queued by replaying a past session: how it went then (pastSessions.ts). */
  replay?: Moment;
}

/** A track's play in a past listening session, shown while it's replayed. */
export interface Moment {
  /** When that session started (server ms); it names the session. */
  sessionStartMs: number;
  /** When this track started then. */
  atMs: number;
  /** Named people who had the room open then. */
  listeners: string[];
  end: MomentEnd;
}

/** How a track stopped then. `playedSec` is how long it had played, pauses not counted. */
export type MomentEnd =
  | { how: "finished" }
  | { how: "skipped"; /** Who skipped it, when a named person did. */ by?: string; playedSec: number }
  | { how: "interrupted"; playedSec: number };

/** A Discord member: their user id and the display name they had then. */
export interface Person {
  userId: string;
  name: string;
}

/** How a played track stopped, as the site shows it. */
export type PlayedEnd = { how: "finished" } | { how: "skipped"; /** Who skipped it, when a named person did. */ by?: string } | { how: "autoSkipped" };

/** A track in the room's history: what played, when it stopped and how. */
export interface PlayedTrack extends Track {
  /** When it stopped playing (server ms). Absent on entries saved before this was kept. */
  endedAtMs?: number;
  end?: PlayedEnd;
}

export interface CurrentTrack extends Track {
  startedAtServerMs: number;
  pausedAtPositionSec?: number;
  /** The video's chapters, once looked up (chapters.ts); only the playing track has them. */
  chapters?: Chapter[];
  /** Its SponsorBlock segments the site offers to skip, once looked up (segments.ts). */
  segments?: Segment[];
}

/** A YouTube chapter: where it starts and its title. */
export interface Chapter {
  title: string;
  startSec: number;
}

/** The kinds of SponsorBlock segment the site offers to skip. */
export const SEGMENT_KINDS = ["nonMusic", "intro", "outro", "sponsor", "promo"] as const;
export type SegmentKind = (typeof SEGMENT_KINDS)[number];

/** A stretch of a video the room may skip: in order, never overlapping. */
export interface Segment {
  kind: SegmentKind;
  startSec: number;
  endSec: number;
}

/** The current track as a queue or history entry: no playback state, chapters or segments. */
export function plainTrack(current: CurrentTrack): Track {
  const { startedAtServerMs: _s, pausedAtPositionSec: _p, chapters: _c, segments: _g, ...track } = current;
  return track;
}

export interface Session {
  id: string;
  guildId: string;
  /** The Discord text channel (or thread) the room belongs to; absent on a guild's room from before rooms per channel until a channel takes it over. */
  channelId?: string;
  /** That channel's name, shown on the site as "#name". */
  channelName?: string;
  /** Bumped on every timeline change (track, play/pause, seek) so clients can drop stale state. */
  epoch: number;
  current?: CurrentTrack;
  queue: Track[];
  history: PlayedTrack[];
  /** When false, playback stops after each track instead of advancing the queue. */
  autoplay: boolean;
  advanceTimer?: NodeJS.Timeout;
  clients: Set<WebSocket>;
  /** videoId -> client ids that reported the video as unembeddable. */
  errorTally: Map<string, Set<string>>;
  /** Tracks removed from the queue lately, so a browser can undo a removal. Oldest first. */
  recentlyRemoved: RemovedTrack[];
  /** The queue as it was before the latest shuffle or clear, so a browser can undo it (queueUndo.ts). */
  queueUndo?: QueueSnapshot;
  /** What the latest replay of a past session replaced, so it can be undone for a while. */
  replaced?: ReplacedQueue;
}

/** The room as it was before a replay: what played (and where it was), and the queue. */
export interface ReplacedQueue {
  current?: Track;
  queue: Track[];
  atMs: number;
}

/** Something that happened to a session, for the Discord action log. `by` is the
 * Discord / join-link display name; absent for anonymous browsers and automatic events. */
export type LastAction = { by?: string } & (
  | { kind: "play" | "pause" }
  /** Paused because nobody was on the site, and resumed when someone came back. */
  | { kind: "idlePause" | "idleResume" }
  | { kind: "skip"; title: string }
  | { kind: "start"; title: string }
  | { kind: "autoSkip"; title: string }
  | { kind: "finished" }
  | { kind: "enqueue"; /** Track title, or the playlist name ("" if unnamed) when count > 1. */ title: string; count: number; /** 1-based queue slot; absent when it started right away. */ position?: number; /** Queued at the front with /playnext. */ next?: true; /** Tracks the source had, when some didn't make it. */ of?: number; /** Why: "2 not found on YouTube". */ dropped?: string; /** Starts here (a link's ?t=). */ fromSec?: number; /** The same video is already playing or at this 1-based slot. */ alsoAt?: number | "now"; /** How many of a playlist's tracks were already playing or queued. */ alreadyQueued?: number }
  | { kind: "remove" | "restore"; title: string }
  | { kind: "reorder"; title: string; to: number }
  | { kind: "seek"; title: string; toSec: number }
  /** Jumped past a SponsorBlock segment with the site's skip button. */
  | { kind: "skipSegment"; title: string; segment: SegmentKind }
  | { kind: "clear" | "shuffle"; count: number }
  /** A shuffle or clear taken back from the site; `count` is how many tracks it touched. */
  | { kind: "undo"; undid: "clear" | "shuffle"; count: number }
  | { kind: "autoplay"; enabled: boolean }
  | { kind: "playlistDelete"; name: string; count: number }
  /** A past session replaced the queue: when it started, its tracks, and how many it replaced (playing included). */
  | { kind: "relive"; startMs: number; count: number; replaced: number }
  /** A replay undone: how many tracks came back. */
  | { kind: "unrelive"; count: number }
  /** The server's settings changed (/settings): what each is now, as words ("time zone **Europe/Paris**"). */
  | { kind: "settings"; changes: string[] }
);

export interface RemovedTrack {
  track: Track;
  index: number;
  removedAtMs: number;
}

/** A queue before a shuffle or clear. */
export interface QueueSnapshot {
  id: number;
  kind: "clear" | "shuffle";
  /** The queue before it, as the same track objects. */
  before: Track[];
  atMs: number;
}

export type SerializedSession = Omit<Session, "advanceTimer" | "clients" | "errorTally" | "recentlyRemoved" | "queueUndo" | "replaced">;

/** `id` is a saved room's id when restoring one; new rooms get a random, unguessable id. */
export function createSession(guildId: string, id = randomBytes(9).toString("base64url")): Session {
  return {
    id,
    guildId,
    epoch: 0,
    queue: [],
    history: [],
    autoplay: true,
    clients: new Set(),
    errorTally: new Map(),
    recentlyRemoved: [],
  };
}

export function serializeForClient(session: Session): SerializedSession {
  const { advanceTimer: _t, clients: _c, errorTally: _e, recentlyRemoved: _r, queueUndo: _u, replaced: _q, ...rest } = session;
  return rest;
}

type Listener = (session: Session) => void;
const listeners = new Set<Listener>();

export function onSessionChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifySessionChange(session: Session): void {
  for (const fn of listeners) fn(session);
}

/** `silent` actions are reported by whoever caused them (a slash command's own reply). */
type ActionListener = (session: Session, action: LastAction, silent: boolean) => void;
const actionListeners = new Set<ActionListener>();

export function onAction(fn: ActionListener): () => void {
  actionListeners.add(fn);
  return () => actionListeners.delete(fn);
}

export function emitAction(session: Session, action: LastAction, silent = false): void {
  for (const fn of actionListeners) fn(session, action, silent);
}

/** How a track stopped being the current one. */
export type TrackEnd =
  | { how: "finished" }
  | { how: "skipped"; /** Discord user id, when a named person skipped. */ byUserId?: string; /** Their display name. */ by?: string }
  | { how: "autoSkipped" };

/**
 * The current track changed: `ended` was retired (absent when nothing was
 * playing), `started` began (absent when playback stopped). Fires before the
 * session change that follows it.
 */
type TrackListener = (session: Session, ended: { track: CurrentTrack; end: TrackEnd } | undefined, started: CurrentTrack | undefined) => void;
const trackListeners = new Set<TrackListener>();

export function onTrackChange(fn: TrackListener): () => void {
  trackListeners.add(fn);
  return () => trackListeners.delete(fn);
}

export function emitTrackChange(
  session: Session,
  ended: { track: CurrentTrack; end: TrackEnd } | undefined,
  started: CurrentTrack | undefined,
): void {
  for (const fn of trackListeners) fn(session, ended, started);
}
