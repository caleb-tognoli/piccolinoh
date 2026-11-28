import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { chapterIndexAt } from "../lib/chapters";
import { SEGMENT_TITLES, segmentAt } from "../lib/segments";
import { formatLength, formatSec } from "../lib/format";
import { trackPosition } from "../net";
import type { Chapter, CurrentTrack } from "../protocol";
import { rights } from "../rights";
import { connected, sendControl, session, showRemaining, toggleRemaining } from "../store";
import { cn } from "../ui/cn";

const TICK_MS = 250;
const KEY_STEP_SEC = 5;
const PENDING_TIMEOUT_MS = 2000;
/** Space left between chapter segments on the bar. */
const CHAPTER_GAP_PX = 2;

/** Re-renders every tick while the track plays, so positions read from it stay current. */
function useTicker(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => window.clearInterval(id);
  }, [active]);
}

/** The chapter playing at `sec`, when the track has chapters. */
function chapterAt(track: CurrentTrack, sec: number): Chapter | undefined {
  const chapters = track.chapters;
  return chapters && chapters.length > 1 ? chapters[chapterIndexAt(chapters, sec)] : undefined;
}

/**
 * "1:23 / 4:05", or "-2:42" left, plus the chapter playing; clicking switches
 * between the two times for this browser.
 */
export function TimeReadout({ track }: { track: CurrentTrack }) {
  useTicker(track.pausedAtPositionSec == null);
  const duration = track.durationSec;
  // A track whose length isn't known yet just counts up.
  const position = Math.max(0, duration > 0 ? Math.min(duration, trackPosition(track)) : trackPosition(track));
  const remaining = showRemaining.value;
  const chapter = chapterAt(track, position);
  return (
    <button
      type="button"
      class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-sm whitespace-nowrap text-muted transition-colors select-none hover:text-ink"
      title={remaining ? "Show elapsed time" : "Show time remaining"}
      onClick={toggleRemaining}
    >
      <span class="shrink-0 tabular-nums">
        {remaining && duration > 0 ? `-${formatSec(duration - position)}` : `${formatSec(position)} / ${formatLength(duration)}`}
      </span>
      {chapter && (
        <span class="min-w-0 truncate" data-testid="current-chapter">
          · {chapter.title}
        </span>
      )}
    </button>
  );
}

/**
 * Shared timeline: click or drag to seek the room, arrow keys step 5 s. A
 * track with chapters shows them as segments, YouTube-style.
 */
export function Progress({ track }: { track: CurrentTrack }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [dragSec, setDragSec] = useState<number | null>(null);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  // A seek we sent, shown until the server's new state arrives so the bar doesn't snap back.
  const [pendingSec, setPendingSec] = useState<number | null>(null);
  const epoch = session.value?.epoch;
  const paused = track.pausedAtPositionSec != null;
  const duration = track.durationSec;
  // Until a track's length is known there's nothing to seek along.
  // Seeking moves everyone: where the server has a DJ role, it's a DJ's.
  const enabled = connected.value && duration > 0 && rights.value.dj;

  useTicker(!paused);

  useEffect(() => setPendingSec(null), [epoch]);
  useEffect(() => {
    if (pendingSec == null) return;
    const id = window.setTimeout(() => setPendingSec(null), PENDING_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }, [pendingSec]);

  const clamp = (sec: number): number => Math.max(0, Math.min(duration, sec));
  const position = clamp(dragSec ?? pendingSec ?? trackPosition(track));
  const pct = duration > 0 ? (position / duration) * 100 : 0;

  const chapters = track.chapters && track.chapters.length > 1 ? track.chapters : undefined;
  const segments = chapters
    ? chapters.map((c, i) => ({ start: c.startSec, end: chapters[i + 1]?.startSec ?? duration }))
    : [{ start: 0, end: duration }];
  const pointerSec = dragSec ?? hoverSec;
  const pointerIndex = chapters && pointerSec != null ? chapterIndexAt(chapters, pointerSec) : -1;
  const playingChapter = chapterAt(track, position);

  // The tooltip stays inside the bar: its centre is kept half its width from either end.
  const tipRef = useRef<HTMLDivElement>(null);
  const [tipHalf, setTipHalf] = useState(0);
  const tipTitle = chapters?.[pointerIndex]?.title;
  // SponsorBlock segments (the skip button's), tinted on the bar.
  const skippable = duration > 0 ? track.segments?.filter((s) => s.startSec < duration) : undefined;
  const pointerSegment = pointerSec != null ? segmentAt(skippable, pointerSec) : undefined;
  const tipKind = pointerSegment && SEGMENT_TITLES[pointerSegment.kind];
  useLayoutEffect(() => {
    if (tipRef.current) setTipHalf(tipRef.current.offsetWidth / 2);
  }, [tipTitle, tipKind, pointerSec != null]);

  const pctOf = (sec: number): number => (duration > 0 ? (sec / duration) * 100 : 0);
  const fill = (sec: number, start: number, end: number): string =>
    `${Math.max(0, Math.min(1, (sec - start) / (end - start))) * 100}%`;

  const secAt = (clientX: number): number => {
    const rect = barRef.current!.getBoundingClientRect();
    return clamp(((clientX - rect.left) / rect.width) * duration);
  };
  const seek = (sec: number): void => {
    setPendingSec(sec);
    sendControl({ kind: "seek", toSec: sec });
  };

  return (
    <div class={cn(!enabled && "opacity-50")}>
      <div
        ref={barRef}
        role="slider"
        tabIndex={enabled ? 0 : -1}
        aria-label="Seek"
        aria-disabled={!enabled}
        aria-valuemin={0}
        aria-valuemax={Math.floor(duration)}
        aria-valuenow={Math.floor(position)}
        aria-valuetext={`${formatSec(position)} of ${formatSec(duration)}${playingChapter ? `, ${playingChapter.title}` : ""}`}
        class={cn(
          "group relative flex h-6 touch-none items-center select-none focus-visible:outline-none",
          enabled ? "cursor-pointer" : "cursor-not-allowed",
        )}
        onPointerDown={(e) => {
          if (!enabled || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragSec(secAt(e.clientX));
        }}
        onPointerMove={(e) => {
          if (!enabled) return;
          const sec = secAt(e.clientX);
          setHoverSec(sec);
          if (dragSec != null) setDragSec(sec);
        }}
        onPointerUp={() => {
          if (dragSec == null) return;
          seek(dragSec);
          setDragSec(null);
        }}
        onPointerCancel={() => setDragSec(null)}
        onPointerLeave={() => setHoverSec(null)}
        onKeyDown={(e) => {
          // Ctrl+arrows jump chapters (Shortcuts.tsx).
          if (!enabled || e.ctrlKey || e.metaKey || e.altKey) return;
          const step = { ArrowLeft: -KEY_STEP_SEC, ArrowDown: -KEY_STEP_SEC, ArrowRight: KEY_STEP_SEC, ArrowUp: KEY_STEP_SEC }[e.key];
          if (step != null) seek(clamp(position + step));
          else if (e.key === "Home") seek(0);
          else return;
          e.preventDefault();
        }}
      >
        <div class="relative h-2 w-full">
          {segments.map(({ start, end }, i) => (
            <div
              key={start}
              data-testid="progress-segment"
              class={cn(
                "absolute top-1/2 -translate-y-1/2 overflow-hidden rounded-full bg-raised transition-[height]",
                i === pointerIndex ? "h-2" : "h-1 group-hover:h-1.5",
              )}
              style={{
                left: `${pctOf(start)}%`,
                width: i < segments.length - 1 ? `calc(${pctOf(end - start)}% - ${CHAPTER_GAP_PX}px)` : `${pctOf(end - start)}%`,
              }}
            >
              {hoverSec != null && dragSec == null && (
                <div class="absolute inset-y-0 left-0 bg-ink/15" style={{ width: fill(hoverSec, start, end) }} />
              )}
              <div class="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: fill(position, start, end) }} />
            </div>
          ))}
          {skippable?.map((s) => (
            <div
              key={s.startSec}
              data-testid="progress-skippable"
              class="pointer-events-none absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-warning/70 transition-[height] group-hover:h-1.5"
              style={{ left: `${pctOf(s.startSec)}%`, width: `${pctOf(Math.min(s.endSec, duration) - s.startSec)}%` }}
            />
          ))}
        </div>
        <div
          class={cn(
            "absolute size-3.5 -translate-x-1/2 rounded-full bg-ink shadow-md shadow-black/40 transition-opacity group-focus-visible:ring-4 group-focus-visible:ring-accent/50",
            dragSec != null ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
          )}
          style={{ left: `${pct}%` }}
        />
        {pointerSec != null && (
          <div
            ref={tipRef}
            class="pointer-events-none absolute bottom-full mb-1 flex max-w-[min(16rem,100%)] -translate-x-1/2 flex-col items-center rounded-md bg-raised px-1.5 py-0.5 text-xs shadow-lg shadow-black/40 ring-1 ring-line"
            style={{ left: `clamp(${tipHalf}px, ${pctOf(pointerSec)}%, calc(100% - ${tipHalf}px))` }}
          >
            {tipTitle && <span class="max-w-full truncate font-medium">{tipTitle}</span>}
            {tipKind && <span class="max-w-full truncate font-medium text-warning">{tipKind}</span>}
            <span class="tabular-nums">{formatSec(pointerSec)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
