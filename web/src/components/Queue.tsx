import { GripVertical, ListMusic, X } from "lucide-preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { formatSec } from "../lib/format";
import { shiftFor, useListDrag } from "../lib/listDrag";
import type { Track } from "../protocol";
import { canEdit } from "../playlists";
import { connected, hideToast, sendControl, session, showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { Panel } from "../ui/Panel";
import { ROW_ACTIONS } from "../ui/rowActions";
import { AddBox } from "./AddBox";
import { AddToPlaylist } from "./AddToPlaylist";
import { Thumbnail } from "./Thumbnail";
import { NowRow, PlayedRow, useMinuteClock } from "./Timeline";

const UNDO_TOAST_MS = 6000;
/** Rows rendered before "Show all": a whole imported playlist would make every update slow. */
export const QUEUE_WINDOW = 200;
/** Played tracks shown above the playing one before "Show earlier". */
const PLAYED_WINDOW = 50;
/** How much of the last played row shows above the playing one, hinting there's history to scroll to. */
const PEEK_PX = 36;
/** How long a scroll we started counts as ours, not the user's. */
const OWN_SCROLL_MS = 700;

function removeTrack(index: number, title: string, videoId: string): void {
  sendControl({ kind: "remove", index });
  const text = `Removed “${title}”`;
  showToast(text, {
    durationMs: UNDO_TOAST_MS,
    action: {
      label: "Undo",
      run: () => {
        sendControl({ kind: "restore", videoId });
        hideToast(text);
      },
    },
  });
}

/**
 * The room's timeline: what played (dimmed, oldest first), what's playing, and
 * the queue. It opens scrolled to what's playing and follows each new track,
 * unless someone scrolled away to look at something.
 */
export function Queue() {
  const s = session.value;
  const queue = s?.queue ?? [];
  const history = s?.history ?? [];
  const current = s?.current;
  const totalSec = queue.reduce((sum, t) => sum + t.durationSec, 0);
  const scroller = useRef<HTMLDivElement>(null);
  const nowRow = useRef<HTMLLIElement>(null);
  const upNext = useRef<HTMLDivElement>(null);
  const { listRef, drag, shown, handleProps } = useListDrag(
    queue,
    (from, to) => sendControl({ kind: "reorder", from, to }),
    scroller,
  );
  const canReorder = connected.value && shown.length > 1;
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? shown : shown.slice(0, QUEUE_WINDOW);
  const hidden = shown.length - visible.length;
  const [showEarlier, setShowEarlier] = useState(false);
  const played = showEarlier ? history : history.slice(-PLAYED_WINDOW);
  const earlier = history.length - played.length;
  const nowMs = useMinuteClock();

  // Following: whether what's playing is at the top of the list, so the next track should be too.
  const following = useRef(true);
  const ownScrollUntil = useRef(0);
  /** How far the playing row (or the queue, with nothing playing) sits below the list's top edge. */
  const anchorOffset = () => {
    const list = scroller.current;
    const anchor = nowRow.current ?? upNext.current;
    if (!list || !anchor) return 0;
    return anchor.getBoundingClientRect().top - list.getBoundingClientRect().top;
  };
  const peek = played.length > 0 ? PEEK_PX : 0;
  const scrollToNow = (smooth: boolean) => {
    const list = scroller.current;
    if (!list) return;
    ownScrollUntil.current = performance.now() + OWN_SCROLL_MS;
    list.scrollTo({ top: list.scrollTop + anchorOffset() - peek, behavior: smooth ? "smooth" : "instant" });
    following.current = true;
  };
  const onScroll = () => {
    if (performance.now() < ownScrollUntil.current) return;
    // Near where we'd put it, or the list can't scroll that far: still following.
    const list = scroller.current!;
    const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
    following.current = Math.abs(anchorOffset() - peek) < 24 || (atEnd && anchorOffset() > peek);
  };
  const trackKey = `${history.length}:${current?.videoId ?? ""}`;
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      scrollToNow(false);
    } else if (following.current) {
      scrollToNow(true);
    }
  }, [trackKey]);

  const nothingQueued = (
    <>
      Nothing queued.{" "}
      {canEdit.value ? (
        "Search above, or queue a playlist."
      ) : (
        <>
          Add videos with <code class="rounded bg-raised px-1.5 py-0.5 text-ink">/play</code> in Discord.
        </>
      )}
    </>
  );

  return (
    <Panel
      title="Queue"
      count={queue.length}
      meta={
        queue.length > 0 ? (
          <span class="flex items-center gap-1">
            {formatSec(totalSec)} total
            <AddToPlaylist
              videoIds={[...(current ? [current.videoId] : []), ...queue.map((t) => t.videoId)]}
              label="Save what's playing and the queue to a playlist"
              class="-my-1.5"
            />
          </span>
        ) : undefined
      }
    >
      <AddBox target={{ kind: "queue" }} />
      {history.length === 0 && !current && queue.length === 0 ? (
        <p class="text-sm text-muted">{nothingQueued}</p>
      ) : (
        <div
          ref={scroller}
          onScroll={onScroll}
          class={cn(
            "scroll-thin relative -mx-2 flex max-h-[min(28rem,60dvh)] flex-col gap-0.5 overflow-y-auto overscroll-contain lg:max-h-[32rem]",
            drag && "select-none",
          )}
        >
          {earlier > 0 && (
            <Button variant="ghost" size="sm" class="w-full shrink-0" onClick={() => setShowEarlier(true)}>
              Show {earlier.toLocaleString()} earlier
            </Button>
          )}
          {(played.length > 0 || current) && (
            <ol class="flex flex-col gap-0.5" aria-label="Played and playing">
              {played.map((track, i) => (
                <PlayedRow key={`${history.length - played.length + i}-${track.videoId}`} track={track} nowMs={nowMs} />
              ))}
              {current && <NowRow track={current} rowRef={nowRow} />}
            </ol>
          )}
          <div ref={upNext} class="shrink-0" />
          {queue.length === 0 ? (
            <p class="px-2 py-2 text-sm text-muted">{nothingQueued}</p>
          ) : (
            <ol ref={listRef} class="relative flex flex-col gap-0.5" aria-label="Up next">
              {visible.map((track, index) => {
                const dragging = drag?.from === index;
                const offset = drag ? (dragging ? drag.offsetY : shiftFor(drag, index)) : 0;
                return (
                  <li
                    key={`${index}-${track.videoId}`}
                    class={cn(
                      "group flex items-center gap-1 rounded-lg py-2 pr-2 pl-0.5",
                      dragging ? "relative z-10 bg-raised shadow-lg ring-1 shadow-black/40 ring-line" : "hover:bg-raised",
                      drag && !dragging && "transition-transform duration-150",
                    )}
                    style={offset ? { transform: `translateY(${offset}px)` } : undefined}
                  >
                    <button
                      type="button"
                      data-handle
                      aria-label={`Move ${track.title} (arrow keys)`}
                      title="Drag to reorder"
                      disabled={!canReorder}
                      class={cn(
                        "flex h-10 w-5 shrink-0 touch-none items-center justify-center rounded text-muted/60 hover:text-ink disabled:invisible",
                        dragging ? "cursor-grabbing text-ink" : "cursor-grab",
                      )}
                      {...handleProps(index)}
                    >
                      <GripVertical class="size-4" />
                    </button>
                    <div class="relative shrink-0">
                      <Thumbnail videoId={track.videoId} class="pointer-events-none w-24" />
                      <span class="absolute right-1 bottom-1 rounded bg-black/75 px-1 text-[11px] leading-4 font-medium tabular-nums">
                        {formatSec(track.durationSec)}
                      </span>
                    </div>
                    <div class="ml-2 min-w-0 flex-1">
                      {index === 0 && (
                        <p class="text-[11px] font-semibold tracking-wider text-accent uppercase">Up next</p>
                      )}
                      <p class="line-clamp-2 text-sm leading-snug font-medium" title={track.title}>
                        {track.title}
                      </p>
                      <p class="flex gap-1 text-xs text-muted">
                        <span class="truncate">{track.author}</span>
                        {track.startSec ? <span class="shrink-0">· from {formatSec(track.startSec)}</span> : null}
                        {track.addedBy ? <span class="max-w-[45%] shrink-0 truncate">· {track.addedBy.name}</span> : null}
                      </p>
                      {track.fromPlaylist ? (
                        <p class="flex items-center gap-1 text-xs text-muted" title={`From the playlist “${track.fromPlaylist.name}”`}>
                          <ListMusic class="size-3 shrink-0" aria-hidden />
                          <span class="truncate">{track.fromPlaylist.name}</span>
                        </p>
                      ) : null}
                    </div>
                    <div class={ROW_ACTIONS}>
                      <AddToPlaylist videoIds={[track.videoId]} />
                      <Button
                        variant="ghost"
                        size="xs"
                        icon
                        aria-label={`Remove ${track.title}`}
                        title="Remove"
                        disabled={!connected.value || drag != null}
                        onClick={() => removeTrack(index, track.title, track.videoId)}
                      >
                        <X class="size-4" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {hidden > 0 && (
            <Button variant="ghost" size="sm" class="mt-2 w-full shrink-0" onClick={() => setShowAll(true)}>
              Show all {shown.length.toLocaleString()} ({hidden.toLocaleString()} more)
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
}
