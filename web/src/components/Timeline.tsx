// The rows above the queue in the Queue panel: what already played, and what's
// playing now. Together with the queue they read as one timeline.
import { Pause, Play, Plus, RotateCcw, SkipForward } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { formatLength } from "../lib/format";
import { serverNow, trackPosition } from "../net";
import { act, canEdit } from "../playlists";
import type { CurrentTrack, PlayedTrack } from "../protocol";
import { mayHandle } from "../rights";
import { connected, session, showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { Menu, MENU_ITEM } from "../ui/Menu";
import { ROW_ACTIONS } from "../ui/rowActions";
import { Thumbnail } from "./Thumbnail";
import { TrackMenu } from "./TrackMenu";

const MINUTE_MS = 60_000;

/** "just now", "12 min ago", "2 h ago", then the clock ("21:40") or the day ("Mon 21:40"). */
export function playedAgo(endedAtMs: number, nowMs: number): string {
  const ago = nowMs - endedAtMs;
  if (ago < MINUTE_MS) return "just now";
  if (ago < 60 * MINUTE_MS) return `${Math.floor(ago / MINUTE_MS)} min ago`;
  if (ago < 3 * 60 * MINUTE_MS) return `${Math.floor(ago / (60 * MINUTE_MS))} h ago`;
  const at = new Date(endedAtMs);
  const clock = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date(nowMs).toDateString()
    ? clock
    : `${at.toLocaleDateString([], { weekday: "short" })} ${clock}`;
}

/** Re-renders every half minute, so "N min ago" stays true. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const id = window.setInterval(() => setNow(serverNow()), MINUTE_MS / 2);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

function endText(track: PlayedTrack): string | undefined {
  switch (track.end?.how) {
    case "skipped":
      return track.end.by ? `skipped by ${track.end.by}` : "skipped";
    case "autoSkipped":
      return "couldn't play here";
    default:
      return undefined;
  }
}

type Replayable = { videoId: string; title: string };

async function replay(track: Replayable, how: "now" | "next" | "end"): Promise<void> {
  const done = await act({ kind: "enqueueVideo", videoId: track.videoId, next: how === "next", now: how === "now" });
  if (!done || how === "now") return; // the player itself shows it
  showToast(how === "next" ? `“${track.title}” plays next` : `Queued “${track.title}”`, { durationMs: 2500 });
}

/**
 * Replay icon with a menu: play it now, next, or at the end of the queue.
 * `playing` leaves out "Play now", which would only restart it. Named browsers only.
 */
function ReplayButton({ track, playing = false }: { track: Replayable; playing?: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!canEdit.value) return null;
  const pick = (how: "now" | "next" | "end") => {
    setOpen(false);
    void replay(track, how);
  };
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        size="xs"
        icon
        aria-label={`Play ${track.title} again`}
        title="Play again"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!connected.value}
        onClick={() => setOpen(!open)}
      >
        <RotateCcw class="size-4" />
      </Button>
      {open && button.current && (
        <Menu anchor={button.current} onClose={() => setOpen(false)}>
          {!playing && mayHandle(session.value?.current) && (
            <button type="button" role="menuitem" class={MENU_ITEM} onClick={() => pick("now")}>
              <Play class="size-4 text-muted" /> Play now
            </button>
          )}
          <button type="button" role="menuitem" class={MENU_ITEM} onClick={() => pick("next")}>
            <SkipForward class="size-4 text-muted" /> Play next
          </button>
          <button type="button" role="menuitem" class={MENU_ITEM} onClick={() => pick("end")}>
            <Plus class="size-4 text-muted" /> Add to queue
          </button>
        </Menu>
      )}
    </>
  );
}

/** A track that already played: dimmed, with how and when it ended. */
export function PlayedRow({ track, nowMs }: { track: PlayedTrack; nowMs: number }) {
  const ended = endText(track);
  const when = track.endedAtMs != null ? playedAgo(track.endedAtMs, nowMs) : undefined;
  const story = [ended, when].filter(Boolean).join(" · ");
  return (
    <li data-track-row class="group relative flex items-center gap-1 rounded-lg py-2 pr-2 pl-0.5 hover:bg-raised">
      {/* Lines the thumbnails up with the queue's, which have a drag handle here. */}
      <span class="w-5 shrink-0" aria-hidden />
      <div class="relative shrink-0 opacity-60 transition-opacity group-hover:opacity-100">
        <Thumbnail videoId={track.videoId} class="w-24" />
        <span class="absolute right-1 bottom-1 rounded bg-black/75 px-1 text-[11px] leading-4 font-medium tabular-nums">
          {formatLength(track.durationSec)}
        </span>
      </div>
      <div class="ml-2 min-w-0 flex-1 text-muted">
        <p class="line-clamp-2 text-sm leading-snug font-medium text-ink/70 group-hover:text-ink" title={track.title}>
          {track.title}
        </p>
        <p class="flex gap-1 text-xs">
          <span class="truncate">{track.author}</span>
          {track.addedBy ? <span class="max-w-[45%] shrink-0 truncate">· {track.addedBy.name}</span> : null}
        </p>
        {story && (
          <p class={cn("truncate text-xs", track.end?.how === "autoSkipped" && "text-warning/80")}>{story}</p>
        )}
      </div>
      <div class={ROW_ACTIONS}>
        <ReplayButton track={track} />
        <TrackMenu track={{ ...track, atSec: () => track.startSec }} />
      </div>
    </li>
  );
}

/** Three bars bouncing while the room plays; a still pause glyph while it's paused. */
function PlayingGlyph({ paused }: { paused: boolean }) {
  if (paused) return <Pause class="size-3.5 text-accent" aria-label="Paused" />;
  return (
    <span class="flex h-3.5 items-end gap-0.5" aria-label="Playing">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          class="w-0.75 origin-bottom animate-[eq_900ms_ease-in-out_infinite] rounded-full bg-accent motion-reduce:animate-none"
          style={{ height: "100%", animationDelay: `${i * -300}ms` }}
        />
      ))}
    </span>
  );
}

/** The playing track as a compact, accent-tinted row between what played and what's next. */
export function NowRow({ track, rowRef }: { track: CurrentTrack; rowRef?: { current: HTMLLIElement | null } }) {
  const paused = track.pausedAtPositionSec != null;
  return (
    <li
      ref={rowRef}
      data-track-row
      class={cn(
        "group relative flex items-center gap-1 rounded-lg bg-accent/10 py-2 pr-2 pl-0.5",
        "[--row-bg:color-mix(in_oklab,var(--color-accent)_10%,var(--color-surface))]",
        // The outline goes on top, so the hover actions' backdrop doesn't hide its right edge.
        "after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:ring-1 after:ring-accent/25 after:ring-inset",
      )}
    >
      <span class="flex w-5 shrink-0 justify-center">
        <PlayingGlyph paused={paused} />
      </span>
      <div class="relative shrink-0">
        <Thumbnail videoId={track.videoId} class="w-24" />
        <span class="absolute right-1 bottom-1 rounded bg-black/75 px-1 text-[11px] leading-4 font-medium tabular-nums">
          {formatLength(track.durationSec)}
        </span>
      </div>
      <div class="ml-2 min-w-0 flex-1">
        <p class="text-[11px] font-semibold tracking-wider text-accent uppercase">{paused ? "Paused" : "Now playing"}</p>
        <p class="line-clamp-2 text-sm leading-snug font-medium" title={track.title}>
          {track.title}
        </p>
        <p class="flex gap-1 text-xs text-muted">
          <span class="truncate">{track.author}</span>
          {track.addedBy ? <span class="max-w-[45%] shrink-0 truncate">· {track.addedBy.name}</span> : null}
        </p>
      </div>
      <div class={ROW_ACTIONS}>
        <ReplayButton track={track} playing />
        <TrackMenu track={{ ...track, atSec: () => trackPosition(track) }} />
      </div>
    </li>
  );
}
