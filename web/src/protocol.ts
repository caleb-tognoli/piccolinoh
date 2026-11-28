// Mirrors src/watchtogether/{session,protocol}.ts.

export interface Track {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
  startSec?: number;
  addedBy?: { userId: string; name: string };
  fromPlaylist?: { id: number; name: string };
  /** Queued by replaying a past session: how it went then. */
  replay?: Moment;
}

/** A track's play in a past listening session. */
export interface Moment {
  /** When that session started (server ms). */
  sessionStartMs: number;
  /** When this track started then. */
  atMs: number;
  /** Named people who had the room open then. */
  listeners: string[];
  end: MomentEnd;
}

/** How a track stopped then; `playedSec` is how long it had played. */
export type MomentEnd =
  | { how: "finished" }
  | { how: "skipped"; by?: string; playedSec: number }
  | { how: "interrupted"; playedSec: number };

/** A past listening session of the server: music with no break over 4 hours. */
export interface PastSession {
  /** Its first play's id. */
  id: number;
  startMs: number;
  endMs: number;
  /** Tracks a replay queues. */
  tracks: number;
  playedSec: number;
  /** Its first track's title. */
  opener: string;
  /** Who was there, most listening first (a few names). */
  people: string[];
  peopleCount: number;
}

/** A past session and its tracks as a replay queues them. */
export interface PastSessionDetail {
  session: PastSession;
  tracks: Track[];
}

/** How a played track stopped. */
export type PlayedEnd = { how: "finished" } | { how: "skipped"; by?: string } | { how: "autoSkipped" };

/** A history entry: what played, when it stopped (server ms) and how. */
export interface PlayedTrack extends Track {
  endedAtMs?: number;
  end?: PlayedEnd;
}

export interface CurrentTrack extends Track {
  startedAtServerMs: number;
  pausedAtPositionSec?: number;
  /** At least two, the first at 0; absent until looked up, or when the video has none. */
  chapters?: Chapter[];
  /** SponsorBlock segments the room can skip, in order; absent until looked up, or when it has none. */
  segments?: Segment[];
}

export interface Chapter {
  title: string;
  startSec: number;
}

export type SegmentKind = "nonMusic" | "intro" | "outro" | "sponsor" | "promo";

export interface Segment {
  kind: SegmentKind;
  startSec: number;
  endSec: number;
}

export interface SerializedSession {
  id: string;
  guildId: string;
  /** The Discord channel the room belongs to. */
  channelId?: string;
  /** That channel's name, shown as "#name". */
  channelName?: string;
  epoch: number;
  current?: CurrentTrack;
  queue: Track[];
  history: PlayedTrack[];
  autoplay: boolean;
}

export type ControlAction =
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "skip" }
  | { kind: "seek"; toSec: number }
  | { kind: "skipSegment"; startSec: number }
  | { kind: "remove"; index: number }
  | { kind: "restore"; videoId: string }
  | { kind: "reorder"; from: number; to: number }
  | { kind: "autoplayOn" };

export type PlaylistRequest =
  | { kind: "openPlaylist"; playlistId: number | null }
  | { kind: "createPlaylist"; name: string }
  | { kind: "renamePlaylist"; playlistId: number; name: string }
  | { kind: "deletePlaylist"; playlistId: number }
  | { kind: "queuePlaylist"; playlistId: number; next: boolean; shuffle: boolean }
  | { kind: "queuePlaylistTrack"; playlistId: number; index: number; videoId: string; next: boolean }
  | { kind: "movePlaylistTrack"; playlistId: number; from: number; to: number; videoId: string }
  | { kind: "removePlaylistTrack"; playlistId: number; index: number; videoId: string }
  | { kind: "restorePlaylistTrack"; playlistId: number; videoId: string }
  | { kind: "addToPlaylist"; playlistId: number; videoIds: string[] }
  | { kind: "playlistsWith"; videoId: string }
  | { kind: "lookup"; query: string }
  | { kind: "enqueueVideo"; videoId: string; next: boolean; now?: boolean }
  | { kind: "addCollection"; query: string; next: boolean; shuffle?: boolean; playlistId: number | null }
  | { kind: "shuffleQueue" }
  | { kind: "clearQueue" }
  | { kind: "undoQueue"; undoId: number }
  | { kind: "commands" }
  | { kind: "command"; name: string; args: Record<string, string | number | boolean> }
  | { kind: "commandChoices"; name: string; option: string; args: Record<string, string | number | boolean> }
  | { kind: "wrappedLinks"; server: boolean }
  | { kind: "stats"; scope: "server" | "me"; period: StatsPeriod }
  | { kind: "pastSessions"; beforeMs?: number; afterMs?: number }
  | { kind: "pastSession"; id: number }
  | { kind: "relive"; id: number }
  | { kind: "undoRelive" };

export interface CommandChoice {
  name: string;
  value: string;
}

/** What running a command did: a toast's text, plus an address it offers to open or what its Undo takes back. */
export interface CommandDone {
  text: string;
  open?: string;
  undo?: "relive";
}

/** A period the Stats panel's Wrapped menu offers. */
export interface WrappedLink {
  key: string;
  /** "November 2026 (so far)". */
  label: string;
  url: string;
}

/** One option of a command (src/watchtogether/commandService.ts). */
export type CommandOption = { name: string; description: string; required?: boolean } & (
  | {
      type: "string";
      maxLength?: number;
      choices?: CommandChoice[];
      autocomplete?: "playlist" | "timezone";
      /** Its choices depend on the room and the other options: ask for them with a `commandChoices` request. */
      loadChoices?: true;
    }
  | { type: "integer"; min?: number; max?: number }
  | { type: "boolean" }
);

/** A command the site's command box offers: "seek", or "playlist play". */
export interface SiteCommand {
  name: string;
  description: string;
  options: CommandOption[];
  /** Only named browsers may run it. */
  named: boolean;
}

export type StatsPeriod = "week" | "month" | "year" | "all";

export interface StatsTrack {
  videoId: string;
  title: string;
  author: string;
  plays: number;
}

export interface StatsArtist {
  name: string;
  plays: number;
}

/** The guild's stats; people are named, never by Discord id. */
export interface ServerStats {
  kind: "server";
  period: StatsPeriod;
  plays: number;
  playedSec: number;
  tracks: number;
  people: number;
  topTracks: StatsTrack[];
  topArtists: StatsArtist[];
  topDjs: { name: string; plays: number; finishRate?: number }[];
  topListeners: { name: string; listenedSec: number }[];
}

/** This browser's own stats. */
export interface PersonalStats {
  kind: "person";
  period: StatsPeriod;
  optedOut: boolean;
  listenedSec: number;
  heard: number;
  topTracks: StatsTrack[];
  topArtists: StatsArtist[];
  queued: number;
  finishRate?: number;
  skips: number;
}

export interface PlaylistSummary {
  id: number;
  name: string;
  trackCount: number;
  durationSec: number;
}

export interface PlaylistTrack {
  videoId: string;
  title: string;
  author: string;
  durationSec: number;
}

export interface PlaylistDetail {
  id: number;
  name: string;
  tracks: PlaylistTrack[];
}

export type ClientMessage =
  | { type: "hello"; sessionId: string; joinToken?: string; accountToken?: string }
  | { type: "ping"; t0: number }
  | { type: "control"; action: ControlAction }
  | { type: "request"; id: number; request: PlaylistRequest }
  | { type: "playbackError"; videoId: string; code: number }
  | { type: "length"; videoId: string; durationSec: number };

export interface PresenceMember {
  id: string;
  displayName?: string;
  /** Has the server's DJ role (or Manage Server), where it has one. */
  dj?: true;
}

export type ServerMessage =
  /** `userId`: this browser's own Discord id, when it has one. */
  | { type: "welcome"; clientId: string; canEdit: boolean; userId?: string; joinToken?: string }
  /** What it may do now: sent after welcome and whenever the server's settings change. */
  | { type: "rights"; rights: { control: boolean; dj: boolean; admin: boolean } }
  /** A control it sent was refused (the DJ rules), and why. */
  | { type: "refused"; error: string }
  | { type: "playlists"; playlists: PlaylistSummary[] }
  | { type: "playlist"; playlist: PlaylistDetail }
  | { type: "playlistGone"; playlistId: number }
  | ({ type: "reply"; id: number } & ({ ok: true; data?: unknown } | { ok: false; error: string }))
  | { type: "joinToken"; joinToken: string }
  | { type: "state"; session: SerializedSession; serverMs: number }
  | { type: "presence"; members: PresenceMember[] }
  | { type: "pong"; t0: number; serverMs: number };
