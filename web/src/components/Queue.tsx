import { ArrowDown, ArrowUp, GripVertical, History, ListMusic, X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { useFollow } from "../lib/follow";
import { queueStarts, startsIn } from "../lib/eta";
import { trackFilter } from "../lib/filter";
import { formatLength, formatSec, formatTotal } from "../lib/format";
import { clock, endLabel, momentLine } from "../lib/pastSessions";
import { shiftFor, useListDrag } from "../lib/listDrag";
import type { Track } from "../protocol";
import { canEdit } from "../playlists";
import { mayHandle, rights } from "../rights";
import { connected, hideToast, sendControl, session, showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { FilterField } from "../ui/FilterField";
import { Panel } from "../ui/Panel";
import { ROW_ACTIONS } from "../ui/rowActions";
import { AddToPlaylist } from "./AddToPlaylist";
import { QueueMenu } from "./QueueMenu";
import { AnniversaryBanner, ReplayingBanner } from "./ReplayBanners";
import { Thumbnail } from "./Thumbnail";
import { TrackMenu } from "./TrackMenu";
import { NowRow, PlayedRow, useMinuteClock } from "./Timeline";

const UNDO_TOAST_MS = 6000;
/** Rows rendered before "Show all": a whole imported playlist would make every update slow. */
export const QUEUE_WINDOW = 200;
/** Played tracks shown above the playing one before "Show earlier". */
const PLAYED_WINDOW = 50;
/** How much of the last played row shows above the playing one, hinting there's history to scroll to. */
const PEEK_PX = 36;

/** "21:40": the local time `sec` seconds from now. */
function clockAt(sec: number): string {
  return new Date(Date.now() + sec * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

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
  const scroller = useRef<HTMLDivElement>(null);
  const nowRow = useRef<HTMLLIElement>(null);
  const upNext = useRef<HTMLDivElement>(null);
  const { listRef, drag, shown, handleProps } = useListDrag(
    queue,
    (from, to) => sendControl({ kind: "reorder", from, to }),
    scroller,
  );
  const [filter, setFilter] = useState("");
  const matches = trackFilter(filter);
  // Reordering a filtered list would be ambiguous; rows keep their real index for their actions.
  const canReorder = connected.value && shown.length > 1 && !matches;
  const [showAll, setShowAll] = useState(false);
  const indexed = shown.map((track, index) => ({ track, index }));
  const visible = matches ? indexed.filter((r) => matches(r.track)) : showAll ? indexed : indexed.slice(0, QUEUE_WINDOW);
  const hidden = matches ? 0 : shown.length - visible.length;
  const [showEarlier, setShowEarlier] = useState(false);
  const playedAll = history.map((track, index) => ({ track, index }));
  const played = matches
    ? playedAll.filter((r) => matches(r.track))
    : showEarlier
      ? playedAll
      : playedAll.slice(-PLAYED_WINDOW);
  const earlier = matches ? 0 : history.length - played.length;
  const showCurrent = current != null && (!matches || matches(current));
  const listed = history.length + (current ? 1 : 0) + queue.length;
  const matching = played.length + (showCurrent ? 1 : 0) + visible.length;
  const nowMs = useMinuteClock();
  const starts = s ? queueStarts(s, nowMs) : undefined;

  const hasList = history.length > 0 || current != null || queue.length > 0;
  const { away, jump, scrollerProps } = useFollow({
    scroller,
    anchor: () => nowRow.current ?? upNext.current,
    offsetPx: played.length > 0 ? PEEK_PX : 0,
    key: `${history.length}:${current?.videoId ?? ""}`,
    ready: hasList,
    held: () => drag != null || matches != null,
  });
  // Back to what's playing once the filter is cleared.
  const filtering = matches != null;
  const wasFiltering = useRef(false);
  useEffect(() => {
    if (wasFiltering.current && !filtering) jump();
    wasFiltering.current = filtering;
  }, [filtering]);

  const nothingQueued = (
    <>
      Nothing queued.{" "}
      {canEdit.value ? (
        "Search from the top of the page, or queue a playlist."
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
            {formatTotal(queue)} total
            <AddToPlaylist
              videoIds={[...(current ? [current.videoId] : []), ...queue.map((t) => t.videoId)]}
              label="Save what's playing and the queue to a playlist"
              class="-my-1.5"
            />
            {canEdit.value && rights.value.dj && <QueueMenu count={queue.length} class="-my-1.5" />}
          </span>
        ) : undefined
      }
    >
      <AnniversaryBanner session={s} />
      <ReplayingBanner session={s} />
      {hasList && (
        <FilterField
          class="mb-2"
          value={filter}
          onChange={setFilter}
          label="Filter the queue and what played"
          matches={matching}
          total={listed}
        />
      )}
      {!hasList ? (
        <p class="text-sm text-muted">{nothingQueued}</p>
      ) : (
        <div class="relative -mx-2">
          <div
            ref={scroller}
            {...scrollerProps}
            class={cn(
              "scroll-thin relative flex max-h-[min(28rem,60dvh)] flex-col gap-0.5 overflow-y-auto overscroll-contain lg:max-h-[32rem]",
              drag && "select-none",
            )}
          >
            {earlier > 0 && (
              <Button variant="ghost" size="sm" class="w-full shrink-0" onClick={() => setShowEarlier(true)}>
                Show {earlier.toLocaleString()} earlier
              </Button>
            )}
            {(played.length > 0 || showCurrent) && (
              <ol class="flex flex-col gap-0.5" aria-label="Played and playing">
                {played.map(({ track, index }) => (
                  <PlayedRow key={`${index}-${track.videoId}`} track={track} nowMs={nowMs} />
                ))}
                {showCurrent && <NowRow track={current} rowRef={nowRow} />}
              </ol>
            )}
            <div ref={upNext} class="shrink-0" />
            {matches && matching === 0 ? (
              <p class="px-2 py-2 text-sm text-muted">Nothing here matches “{filter.trim()}”.</p>
            ) : queue.length === 0 ? (
              <p class="px-2 py-2 text-sm text-muted">{nothingQueued}</p>
            ) : (
              <ol ref={listRef} class="relative flex flex-col gap-0.5" aria-label="Up next">
                {visible.map(({ track, index }) => {
                  const dragging = drag?.from === index;
                  const offset = drag ? (dragging ? drag.offsetY : shiftFor(drag, index)) : 0;
                  // Estimates follow the queue's real order, so they're left out mid-drag.
                  const startSec = drag ? undefined : starts?.[index];
                  // Someone else's track is only a DJ's to move or remove, where the server has a DJ role.
                  const handled = mayHandle(track);
                  return (
                    <li
                      key={`${index}-${track.videoId}`}
                      data-track-row
                      class={cn(
                        "group relative flex items-center gap-1 rounded-lg py-2 pr-2 pl-0.5",
                        dragging ? "z-10 bg-raised shadow-lg ring-1 shadow-black/40 ring-line" : "hover:bg-raised",
                        drag && !dragging && "transition-transform duration-150",
                      )}
                      style={offset ? { transform: `translateY(${offset}px)` } : undefined}
                    >
                      <button
                        type="button"
                        data-handle
                        aria-label={`Move ${track.title} (arrow keys)`}
                        title="Drag to reorder"
                        disabled={!canReorder || !handled}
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
                          {formatLength(track.durationSec)}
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
                          {startSec != null && (
                            <span class="shrink-0 whitespace-nowrap" title={`Starts around ${clockAt(startSec)}`}>
                              · {startsIn(startSec)}
                            </span>
                          )}
                        </p>
                        {track.replay ? (
                          <p class="flex items-center gap-1 text-xs text-muted" title={momentLine(track.replay)}>
                            <History class="size-3 shrink-0" aria-hidden />
                            <span class="truncate">
                              {clock(track.replay.atMs)}
                              {endLabel(track.replay) ? ` · ${endLabel(track.replay)!}` : ""}
                            </span>
                          </p>
                        ) : null}
                        {track.fromPlaylist ? (
                          <p class="flex items-center gap-1 text-xs text-muted" title={`From the playlist “${track.fromPlaylist.name}”`}>
                            <ListMusic class="size-3 shrink-0" aria-hidden />
                            <span class="truncate">{track.fromPlaylist.name}</span>
                          </p>
                        ) : null}
                      </div>
                      <div class={ROW_ACTIONS}>
                        <TrackMenu track={{ ...track, atSec: () => track.startSec }} />
                        {handled && (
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
                        )}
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
        {away && !drag && !matches && (
          <button
            type="button"
            class="absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-raised pr-3.5 pl-3 text-xs font-medium text-ink shadow-lg shadow-black/50 hover:border-muted/60 motion-safe:animate-[fade-in_150ms]"
            onClick={jump}
          >
            {away === "up" ? <ArrowUp class="size-3.5" /> : <ArrowDown class="size-3.5" />}
            {current ? "Now playing" : "Up next"}
          </button>
        )}
        </div>
      )}
    </Panel>
  );
}
