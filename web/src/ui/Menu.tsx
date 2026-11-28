import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

/** One entry in a `Menu`: give it `role="menuitem"` and this look. */
export const MENU_ITEM =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left outline-none hover:bg-surface focus-visible:bg-surface";

/**
 * A small menu under `anchor` (above it when there's no room below), right
 * edges lined up; or, given `at` (a right-click), at that point. Outside
 * clicks, Escape, scrolling and resizing close it; the first item takes focus.
 */
export function Menu({
  anchor,
  at,
  onClose,
  widthPx = 160,
  children,
}: {
  anchor: HTMLElement;
  at?: { x: number; y: number };
  onClose: () => void;
  widthPx?: number;
  children: ComponentChildren;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const box = at ? { left: at.x + widthPx, top: at.y, bottom: at.y } : { left: r.right, top: r.top, bottom: r.bottom };
    const left = Math.max(8, Math.min(window.innerWidth - widthPx - 8, box.left - widthPx));
    const below = window.innerHeight - box.bottom;
    setPos(below < 150 && box.top > below ? { left, bottom: window.innerHeight - box.top + 4 } : { left, top: box.bottom + 4 });
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [anchor, at?.x, at?.y, widthPx]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // preventDefault: a modal dialog around the menu stays open.
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor.focus();
    };
    const onScroll = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={menu}
      role="menu"
      class="fixed z-30 rounded-lg border border-line bg-raised p-1 text-sm text-ink shadow-xl shadow-black/50"
      style={{
        width: `${widthPx}px`,
        left: `${pos.left}px`,
        top: pos.top != null ? `${pos.top}px` : undefined,
        bottom: pos.bottom != null ? `${pos.bottom}px` : undefined,
      }}
    >
      {children}
    </div>,
    // Inside a modal dialog, so it shows above it (the dialog sits in the top layer).
    anchor.closest("dialog") ?? document.body,
  );
}
