// The commands both Discord and the site run, defined once: name, options,
// who may run them from the site, and what they do. Discord builds slash
// commands from these (commands.ts, playlists.ts); the site's command box runs
// them through siteCommands.ts. Commands that only make sense in Discord
// (/join, /np, /queue, /history, /playlist show…) stay in commands.ts.
// /wrapped and /relive share their definition with Discord, but Discord
// answers them its own way (wrapped.ts, relive.ts); `run` here is the site's.
import type { CommandChoice, CommandOption } from "../watchtogether/commandService.js";
import { applyControl, type ControlAction, type ControlOptions, setAutoplay } from "../watchtogether/control.js";
import { listPastSessions, pastSessionsOpen, relive } from "../watchtogether/pastSessions.js";
import { type AddResult, addTracks, findPlaylist, MAX_NAME_LENGTH, MAX_TRACKS, queuePlaylist } from "../watchtogether/playlists.js";
import { isStatsOptedOut, setStatsOptOut } from "../watchtogether/plays.js";
import { type Actor, refusal } from "../watchtogether/rights.js";
import type { LastAction, Session, Track } from "../watchtogether/session.js";
import { drawThrowbacks, parseDate, statsOpen, THROWBACK_MIN_DAYS, THROWBACK_REST_DAYS } from "../watchtogether/stats.js";
import { derivePosition } from "../watchtogether/timeline.js";
import { periodLabel, roomPeriods, roomWrapped } from "../watchtogether/wrappedLinks.js";
import { sessionChoices } from "./pastSessionChoices.js";
import { settingsSpec } from "./settingsSpec.js";
import { type ResolveResult, resolveArtist, resolveInput } from "./resolver.js";
import { parseSeek } from "./time.js";
import { esc, formatDuration, plural } from "./views.js";

export type OptionSpec = CommandOption;

export type ArgValue = string | number | boolean;
export type Args = Record<string, ArgValue | undefined>;

/** Who's running a command, and in which room. */
export interface CommandContext {
  session: Session;
  /** Display name, for the action log. */
  name?: string;
  /** Discord user id; commands that change playlists or settings need one. */
  userId?: string;
  /** Who they are to the DJ rules (rights.ts); absent, nothing is refused. */
  actor?: Actor;
  /** The caller reports the action itself (Discord's reply is the log line). */
  silent?: boolean;
  /**
   * Called just before slow work (lookups), so Discord can defer its reply;
   * `private` when the answer will be private either way.
   */
  defer(opts?: { private?: boolean }): Promise<void>;
}

/**
 * An error (shown privately), an action (posted as the log line), or a private
 * message. On the site, `undo` offers taking the action back and `open` offers
 * opening an address, from the toast.
 */
export type CommandResult = { error: string } | { action: LastAction; undo?: "relive" } | { message: string; open?: string };

export interface CommandSpec {
  name: string;
  /** Discord subcommand group: "playlist" makes it `/playlist <name>`. */
  group?: "playlist";
  description: string;
  options: OptionSpec[];
  /** Who may run it from the site: anyone in the room, or only named browsers (a /join link). */
  site: "anyone" | "named";
  /** It looks things up, which counts against a site user's lookup allowance. */
  lookup?: boolean;
  run(ctx: CommandContext, args: Args): Promise<CommandResult> | CommandResult;
  /** The choices for its options marked `loadChoices`, given the other arguments so far. */
  choices?(ctx: Pick<CommandContext, "session">, option: string, args: Args): CommandChoice[];
}

/** An error message, or the action that was applied. */
export type Outcome = string | LastAction;

const result = (outcome: Outcome): CommandResult => (typeof outcome === "string" ? { error: outcome } : { action: outcome });

export function controlOptions(ctx: Pick<CommandContext, "name" | "userId" | "silent" | "actor">): ControlOptions {
  return {
    ...(ctx.actor ? { actor: ctx.actor } : {}),
    ...(ctx.name ? { by: ctx.name } : {}),
    ...(ctx.userId ? { userId: ctx.userId } : {}),
    ...(ctx.silent ? { silent: true } : {}),
  };
}

// Session changes shared by commands and Discord's player buttons.

/** Applies `action` unless the DJ rules refuse it: why not, or what happened. */
function control(session: Session, action: ControlAction, opts: ControlOptions): Outcome {
  return refusal(session, action, opts.actor) ?? applyControl(session, action, opts)!;
}

export function pause(session: Session, opts: ControlOptions): Outcome {
  if (!session.current) return "Nothing to pause.";
  if (session.current.pausedAtPositionSec != null) return "Already paused.";
  return control(session, { kind: "pause" }, opts);
}

export function resume(session: Session, opts: ControlOptions): Outcome {
  if (session.current?.pausedAtPositionSec == null) return "Nothing to resume.";
  return control(session, { kind: "play" }, opts);
}

export function seek(session: Session, input: string, opts: ControlOptions): Outcome {
  if (!session.current) return "Nothing playing to seek in.";
  const refused = refusal(session, { kind: "seek", toSec: 0 }, opts.actor);
  if (refused) return refused;
  const toSec = parseSeek(input, derivePosition(session));
  if (toSec === null) return "Use a time like `1:23`, `83`, `+30` or `-10`.";
  if (session.current.durationSec > 0 && toSec > session.current.durationSec) return `That's past the end (${formatDuration(session.current.durationSec)}).`;
  return control(session, { kind: "seek", toSec }, opts);
}

export function skip(session: Session, opts: ControlOptions): Outcome {
  if (!session.current && session.queue.length === 0) return "Nothing to skip.";
  return control(session, { kind: "skip" }, opts);
}

/** Queues a lookup's tracks; its log line says what didn't make it ("12 of 14 tracks · 2 not found"). */
function enqueue(ctx: CommandContext, resolved: ResolveResult, next = false): CommandResult {
  if (!resolved.ok) return { error: resolved.message };
  const queued = applyControl(
    ctx.session,
    { kind: "enqueue", tracks: resolved.tracks, next },
    { ...controlOptions(ctx), ...(resolved.playlistName ? { label: resolved.playlistName } : {}) },
  )!;
  return { action: resolved.dropped ? ({ ...queued, of: resolved.total, dropped: resolved.dropped } as LastAction) : queued };
}

export const THISIS_DEFAULT_COUNT = 50;
const THISIS_MAX_COUNT = 100;
export const RELIVE_UNAVAILABLE = "Past sessions aren't available right now.";
/** How many past sessions the site's /relive offers, newest first (the Past sessions panel has the rest). */
const SITE_SESSION_CHOICES = 50;
export const THROWBACK_DEFAULT_COUNT = 50;
const THROWBACK_MAX_COUNT = 100;

export function noThrowbacks(before?: string): string {
  return (
    `No throwbacks${before ? ` from before ${before.trim()}` : ""} yet. A song becomes one once this server has played it ` +
    `on ${THROWBACK_MIN_DAYS} different days, rarely skipped, and not in the last ${THROWBACK_REST_DAYS} days.`
  );
}

/** The private reply after adding to a playlist: "Added 12 tracks to **chill** · 3 already in it". */
export function addedMessage(added: AddResult, dropped?: string): string {
  const { playlist, created, added: count, duplicates, overflow } = added;
  const name = `**${esc(playlist.name)}**`;
  const head = created
    ? `Made ${name} with ${plural(count, "track")}`
    : count === 0
      ? `Nothing new for ${name}`
      : `Added ${plural(count, "track")} to ${name} (${playlist.tracks.length} now)`;
  const notes = [
    duplicates > 0 ? `${duplicates} already in it` : undefined,
    overflow > 0 ? `${overflow} didn't fit (limit ${MAX_TRACKS})` : undefined,
    dropped,
  ].filter(Boolean);
  return notes.length > 0 ? `${head} · ${notes.join(" · ")}` : head;
}

/** What's playing and/or queued, as plain tracks to keep. */
export function roomTracks(session: Session, what: string): Track[] {
  const tracks: Track[] = [];
  if (what !== "queue" && session.current) {
    const { startedAtServerMs: _s, pausedAtPositionSec: _p, ...track } = session.current;
    tracks.push(track);
  }
  if (what !== "current") tracks.push(...session.queue);
  return tracks;
}

export function playlistNotFound(name: string): string {
  return `No playlist called **${esc(name)}** · \`/playlist list\` shows them.`;
}

const str = (args: Args, name: string): string => String(args[name] ?? "");
const int = (args: Args, name: string): number | undefined => (typeof args[name] === "number" ? (args[name] as number) : undefined);
const bool = (args: Args, name: string): boolean | undefined => (typeof args[name] === "boolean" ? (args[name] as boolean) : undefined);
const query: OptionSpec = { name: "query", description: "Link or search text", type: "string", required: true };
const playlistName: OptionSpec = {
  name: "name",
  description: "Playlist",
  type: "string",
  required: true,
  maxLength: MAX_NAME_LENGTH,
  autocomplete: "playlist",
};

/** Needs a Discord id (always there in Discord; on the site, the router lets only named browsers in). */
const userIdOf = (ctx: CommandContext): string => ctx.userId ?? "";

export const commandSpecs: CommandSpec[] = [
  {
    name: "play",
    description: "Queue a YouTube, SoundCloud, Vimeo or Spotify link, or search YouTube",
    options: [query],
    site: "named",
    lookup: true,
    async run(ctx, args) {
      await ctx.defer();
      return enqueue(ctx, await resolveInput(str(args, "query")));
    },
  },
  {
    name: "playnext",
    description: "Queue a link or a YouTube search to play next",
    options: [query],
    site: "named",
    lookup: true,
    async run(ctx, args) {
      await ctx.defer();
      return enqueue(ctx, await resolveInput(str(args, "query")), true);
    },
  },
  {
    name: "thisis",
    description: "Queue an artist's newest and most popular songs",
    options: [
      { name: "artist", description: "Artist name", type: "string", required: true },
      {
        name: "count",
        description: `How many songs (default ${THISIS_DEFAULT_COUNT})`,
        type: "integer",
        min: 1,
        max: THISIS_MAX_COUNT,
      },
    ],
    site: "named",
    lookup: true,
    async run(ctx, args) {
      await ctx.defer();
      return enqueue(ctx, await resolveArtist(str(args, "artist"), int(args, "count") ?? THISIS_DEFAULT_COUNT));
    },
  },
  {
    name: "throwback",
    description: "Queue songs this server loved but hasn't played in a while",
    options: [
      {
        name: "count",
        description: `How many songs (default ${THROWBACK_DEFAULT_COUNT})`,
        type: "integer",
        min: 1,
        max: THROWBACK_MAX_COUNT,
      },
      {
        name: "before",
        description: "Only songs loved before this date, e.g. 2026, 2026-03 or 2026-03-15",
        type: "string",
      },
    ],
    site: "named",
    async run(ctx, args) {
      if (!statsOpen()) return { error: "Throwbacks aren't available right now." };
      const before = typeof args.before === "string" && args.before.trim() ? args.before : undefined;
      const beforeMs = before ? parseDate(before) : undefined;
      if (before && beforeMs === undefined) {
        return { error: `Couldn't read \`${before}\` as a date. Try 2026, 2026-03 or 2026-03-15.` };
      }
      const { session } = ctx;
      const exclude = [...(session.current ? [session.current.videoId] : []), ...session.queue.map((t) => t.videoId)];
      const picked = drawThrowbacks(session.guildId, int(args, "count") ?? THROWBACK_DEFAULT_COUNT, {
        ...(beforeMs === undefined ? {} : { beforeMs }),
        exclude,
      });
      if (picked.length === 0) return { error: noThrowbacks(before) };
      await ctx.defer();
      const tracks = picked.map(({ videoId, title, author, durationSec }) => ({ videoId, title, author, durationSec }));
      return enqueue(ctx, { ok: true, tracks, playlistName: "Throwbacks" });
    },
  },
  {
    name: "relive",
    description: "Replay a past listening session of this server (replaces the queue)",
    options: [{ name: "session", description: "Which session", type: "string", required: true, loadChoices: true }],
    site: "named",
    async run(ctx, args) {
      if (!pastSessionsOpen()) return { error: RELIVE_UNAVAILABLE };
      const id = Number(str(args, "session"));
      if (!Number.isInteger(id) || id < 1) return { error: "Pick a session from the list." };
      const outcome = await relive(ctx.session, id, controlOptions(ctx));
      return typeof outcome === "string" ? { error: outcome } : { action: outcome, undo: "relive" };
    },
    choices(ctx) {
      if (!pastSessionsOpen()) return [];
      const { sessions } = listPastSessions(ctx.session.guildId, { limit: SITE_SESSION_CHOICES });
      return sessionChoices(sessions, "", Date.now(), SITE_SESSION_CHOICES);
    },
  },
  {
    name: "pause",
    description: "Pause playback",
    options: [],
    site: "anyone",
    run: (ctx) => result(pause(ctx.session, controlOptions(ctx))),
  },
  {
    name: "resume",
    description: "Resume playback",
    options: [],
    site: "anyone",
    run: (ctx) => result(resume(ctx.session, controlOptions(ctx))),
  },
  {
    name: "skip",
    description: "Skip the current video",
    options: [],
    site: "anyone",
    run: (ctx) => result(skip(ctx.session, controlOptions(ctx))),
  },
  {
    name: "seek",
    description: "Jump to a time in the current video",
    options: [{ name: "time", description: "e.g. 1:23, 83, +30 or -10", type: "string", required: true }],
    site: "anyone",
    run: (ctx, args) => result(seek(ctx.session, str(args, "time"), controlOptions(ctx))),
  },
  {
    name: "replay",
    description: "Add the current video back to the queue",
    options: [],
    site: "named",
    run(ctx) {
      const { current } = ctx.session;
      if (!current) return { error: "Nothing playing to replay." };
      const { startedAtServerMs: _s, pausedAtPositionSec: _p, ...track } = current;
      return result(applyControl(ctx.session, { kind: "enqueue", tracks: [track] }, { ...controlOptions(ctx), repeat: true })!);
    },
  },
  {
    name: "remove",
    description: "Remove a video from the queue",
    options: [{ name: "position", description: "Position in the queue", type: "integer", min: 1, required: true }],
    site: "anyone",
    run(ctx, args) {
      const position = int(args, "position")!;
      if (!ctx.session.queue[position - 1]) return { error: `No video at position ${position}.` };
      return result(control(ctx.session, { kind: "remove", index: position - 1 }, controlOptions(ctx)));
    },
  },
  {
    name: "move",
    description: "Move a queued video to a different position",
    options: [
      { name: "from", description: "Current position", type: "integer", min: 1, required: true },
      { name: "to", description: "New position", type: "integer", min: 1, required: true },
    ],
    site: "anyone",
    run(ctx, args) {
      const from = int(args, "from")!;
      const to = int(args, "to")!;
      const size = ctx.session.queue.length;
      if (from > size || to > size) return { error: `The queue has ${size} video${size === 1 ? "" : "s"}; position out of range.` };
      if (from === to) return { error: "Source and target are the same position." };
      return result(control(ctx.session, { kind: "reorder", from: from - 1, to: to - 1 }, controlOptions(ctx)));
    },
  },
  {
    name: "clear",
    description: "Empty the queue (keeps the current video playing)",
    options: [],
    site: "named",
    run(ctx) {
      if (ctx.session.queue.length === 0) return { error: "Queue is already empty." };
      return result(control(ctx.session, { kind: "clear" }, controlOptions(ctx)));
    },
  },
  {
    name: "shuffle",
    description: "Shuffle the queue (keeps the current video playing)",
    options: [],
    site: "named",
    run(ctx) {
      if (ctx.session.queue.length < 2) return { error: "Not enough videos in the queue to shuffle." };
      return result(control(ctx.session, { kind: "shuffle" }, controlOptions(ctx)));
    },
  },
  {
    name: "autoplay",
    description: "Choose whether the next queued video starts automatically",
    options: [{ name: "enabled", description: "On or off", type: "boolean", required: true }],
    site: "named",
    run(ctx, args) {
      const enabled = bool(args, "enabled")!;
      if (ctx.session.autoplay === enabled) return { error: `Autoplay is already ${enabled ? "on" : "off"}.` };
      const refused = refusal(ctx.session, { kind: "autoplay" }, ctx.actor);
      if (refused) return { error: refused };
      return result(setAutoplay(ctx.session, enabled, controlOptions(ctx))!);
    },
  },
  {
    name: "privacy",
    description: "Choose whether your listening and picks count in this server's stats",
    options: [{ name: "count_me", description: "Count me in stats", type: "boolean", required: true }],
    site: "named",
    run(ctx, args) {
      const countMe = bool(args, "count_me")!;
      const { guildId } = ctx.session;
      const userId = userIdOf(ctx);
      if (countMe === !isStatsOptedOut(guildId, userId)) {
        return { error: countMe ? "You're already counted in stats." : "You're already left out of stats." };
      }
      setStatsOptOut(guildId, userId, !countMe);
      return {
        message: countMe
          ? "What you play and listen to here counts in this server's stats again, from now on."
          : "What you play and listen to here no longer counts in this server's stats, from now on. What was already recorded stays. Run `/privacy count_me:True` to be counted again.",
      };
    },
  },
  {
    name: "wrapped",
    description: "This channel's month, quarter or year in music, as a story on the site",
    options: [
      {
        name: "period",
        description: "Which month, quarter or year (default: this month so far)",
        type: "string",
        loadChoices: true,
      },
      { name: "server", description: "The whole server's instead of this channel's", type: "boolean" },
    ],
    site: "anyone",
    run(ctx, args) {
      const period = typeof args.period === "string" && args.period ? args.period : undefined;
      const found = roomWrapped(ctx.session, bool(args, "server") ?? false, period);
      if (typeof found === "string") return { error: found };
      return { message: `Wrapped for ${found.label} is ready`, open: found.url };
    },
    choices(ctx, _option, args) {
      return roomPeriods(ctx.session, bool(args, "server") ?? false).map((p) => ({ name: periodLabel(p), value: p.key }));
    },
  },
  {
    name: "play",
    group: "playlist",
    description: "Queue a playlist",
    options: [
      playlistName,
      { name: "next", description: "Put it at the front of the queue", type: "boolean" },
      { name: "shuffle", description: "Queue it in random order", type: "boolean" },
    ],
    site: "named",
    run(ctx, args) {
      const name = str(args, "name");
      const playlist = findPlaylist(ctx.session.guildId, name);
      if (!playlist) return { error: playlistNotFound(name) };
      return result(
        queuePlaylist(ctx.session, playlist, {
          ...controlOptions(ctx),
          next: bool(args, "next") ?? false,
          shuffle: bool(args, "shuffle") ?? false,
        }),
      );
    },
  },
  {
    name: "add",
    group: "playlist",
    description: "Add a link or a search to a playlist (made if new)",
    options: [playlistName, query],
    site: "named",
    lookup: true,
    async run(ctx, args) {
      await ctx.defer({ private: true }); // lookups can be slow
      const resolved = await resolveInput(str(args, "query"));
      if (!resolved.ok) return { message: resolved.message };
      const added = addTracks(ctx.session.guildId, str(args, "name"), resolved.tracks, userIdOf(ctx));
      return { message: typeof added === "string" ? added : addedMessage(added, resolved.dropped) };
    },
  },
  {
    name: "save",
    group: "playlist",
    description: "Add what's playing and queued to a playlist (made if new)",
    options: [
      playlistName,
      {
        name: "what",
        description: "What to save (default: both)",
        type: "string",
        choices: [
          { name: "What's playing and the queue", value: "both" },
          { name: "What's playing", value: "current" },
          { name: "The queue", value: "queue" },
        ],
      },
    ],
    site: "named",
    run(ctx, args) {
      const tracks = roomTracks(ctx.session, typeof args.what === "string" ? args.what : "both");
      if (tracks.length === 0) return { error: "Nothing to save." };
      const added = addTracks(ctx.session.guildId, str(args, "name"), tracks, userIdOf(ctx));
      return { message: typeof added === "string" ? added : addedMessage(added) };
    },
  },
  settingsSpec,
];

/** "seek" or "playlist play": how a command is named on the site. */
export function fullName(spec: CommandSpec): string {
  return spec.group ? `${spec.group} ${spec.name}` : spec.name;
}

/** Checks raw arguments (from the site) against a command's options; an error message, or the arguments. */
export function checkArgs(spec: CommandSpec, raw: Record<string, unknown>): Args | string {
  const args: Args = {};
  for (const opt of spec.options) {
    let value = raw[opt.name];
    if (typeof value === "string" && opt.type === "string") value = value.trim();
    if (value === undefined || value === null || value === "") {
      if (opt.required) return `Fill in ${opt.name}.`;
      continue;
    }
    switch (opt.type) {
      case "string":
        if (typeof value !== "string") return `${opt.name} should be text.`;
        if (value.length > (opt.maxLength ?? 300)) return `${opt.name} is too long.`;
        if (opt.choices && !opt.choices.some((c) => c.value === value)) return `Pick one of the choices for ${opt.name}.`;
        break;
      case "integer":
        if (typeof value !== "number" || !Number.isInteger(value)) return `${opt.name} should be a whole number.`;
        if (opt.min !== undefined && value < opt.min) return `${opt.name} should be at least ${opt.min}.`;
        if (opt.max !== undefined && value > opt.max) return `${opt.name} should be at most ${opt.max}.`;
        break;
      case "boolean":
        if (typeof value !== "boolean") return `${opt.name} should be yes or no.`;
        break;
    }
    args[opt.name] = value as ArgValue;
  }
  return args;
}
