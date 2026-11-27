// Keeps a scrolling list on one row (the playing track) as it changes, without
// fighting someone who scrolled away to look at something else.
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** How long a scroll we started counts as ours, not the user's. */
const OWN_SCROLL_MS = 700;
/** Scrolled to within this of where we'd put the row, the list is following again. */
const NEAR_PX = 24;
/** After this long without touching the list, the next change brings it back to the row anyway. */
const IDLE_RESUME_MS = 30_000;
/** How often a held-back scroll checks whether it can go now. */
const RETRY_MS = 500;
/** A mouse that moved over the list this recently is in use there; one resting on it isn't. */
const MOUSE_ACTIVE_MS = 3000;

/** Where the row is when it's off screen: above or below what the list shows. */
export type Away = "up" | "down" | null;

/**
 * `key` changes when the row moves (a new track started). The list then scrolls
 * so the row sits `offsetPx` below its top edge, if it was following: it stops
 * following once someone scrolls away, and starts again when they scroll back,
 * call `jump`, or leave the list alone for half a minute. A scroll never happens
 * under the mouse, during a drag, or while a menu is open (it would close it):
 * it waits for those to end. `ready` is whether the list is on screen yet.
 */
export function useFollow({
  scroller,
  anchor,
  offsetPx,
  key,
  ready,
  held,
}: {
  scroller: { current: HTMLElement | null };
  anchor: () => HTMLElement | null;
  offsetPx: number;
  key: string;
  ready: boolean;
  /** Something else wants the list to stay put for now (a drag). */
  held: () => boolean;
}) {
  // A held-back scroll runs from a timer: it needs this render's values, not those of the render that set it.
  const latest = useRef({ anchor, offsetPx, held });
  latest.current = { anchor, offsetPx, held };
  const following = useRef(true);
  const ownScrollUntil = useRef(0);
  const lastTouchedAt = useRef(0);
  const pointerInside = useRef(false);
  const pointerMovedAt = useRef(0);
  const pending = useRef<number | null>(null);
  const [away, setAway] = useState<Away>(null);

  /** How far the row sits below the list's top edge, and where it is relative to what's shown. */
  const measure = () => {
    const list = scroller.current;
    const row = latest.current.anchor();
    if (!list || !row) return null;
    const l = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const where: Away = r.bottom <= l.top + 8 ? "up" : r.top >= l.bottom - 8 ? "down" : null;
    return { offset: r.top - l.top, where };
  };

  const scrollNow = (smooth: boolean) => {
    const list = scroller.current;
    const m = measure();
    following.current = true;
    setAway(null);
    if (!list || !m) return;
    ownScrollUntil.current = performance.now() + OWN_SCROLL_MS;
    list.scrollTo({ top: list.scrollTop + m.offset - latest.current.offsetPx, behavior: smooth ? "smooth" : "instant" });
  };

  const mouseActive = () => pointerInside.current && performance.now() - pointerMovedAt.current < MOUSE_ACTIVE_MS;
  const busy = () => mouseActive() || latest.current.held() || document.querySelector('[role="menu"]') != null;

  /** Scrolls now, or as soon as nothing's in the way. */
  const follow = () => {
    if (pending.current != null) return;
    if (!busy()) return scrollNow(true);
    pending.current = window.setInterval(() => {
      if (busy()) return;
      window.clearInterval(pending.current!);
      pending.current = null;
      if (following.current) scrollNow(true);
    }, RETRY_MS);
  };

  const first = useRef(true);
  useLayoutEffect(() => {
    if (!ready) return;
    if (first.current) {
      first.current = false;
      scrollNow(false);
    } else if (following.current || (!mouseActive() && performance.now() - lastTouchedAt.current > IDLE_RESUME_MS)) {
      following.current = true;
      follow();
    } else {
      setAway(measure()?.where ?? null);
    }
  }, [key, ready]);

  useLayoutEffect(
    () => () => {
      if (pending.current != null) window.clearInterval(pending.current);
    },
    [],
  );

  /** The user did something to the list: a scroll that follows is theirs, not ours. */
  const touched = () => {
    lastTouchedAt.current = performance.now();
    ownScrollUntil.current = 0;
  };

  const onScroll = () => {
    const list = scroller.current;
    const m = measure();
    if (!list || !m) return;
    if (performance.now() >= ownScrollUntil.current) {
      // Near where we'd put the row, or the list can't scroll that far: still following.
      const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
      following.current = Math.abs(m.offset - offsetPx) < NEAR_PX || (atEnd && m.offset > offsetPx);
    }
    setAway(following.current ? null : m.where);
  };

  return {
    /** Off screen, which way: show a way back. */
    away,
    jump: () => scrollNow(true),
    scrollerProps: {
      onScroll,
      onWheel: touched,
      onTouchMove: touched,
      onPointerDown: touched,
      onKeyDown: touched,
      onPointerMove: (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        pointerInside.current = true;
        pointerMovedAt.current = performance.now();
      },
      onPointerLeave: () => {
        pointerInside.current = false;
      },
    },
  };
}
