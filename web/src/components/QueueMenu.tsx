// The Queue panel's ⋯ menu: shuffle or clear the whole queue, each with an
// Undo toast. Named browsers only (the server refuses guests).
import { Ellipsis, Shuffle, Trash2 } from "lucide-preact";
import { useRef, useState } from "preact/hooks";
import { act } from "../playlists";
import { connected, hideToast, showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { Menu, MENU_ITEM } from "../ui/Menu";

const UNDO_TOAST_MS = 6000;

async function change(kind: "shuffleQueue" | "clearQueue"): Promise<void> {
  const done = await act<{ undoId: number; count: number }>({ kind });
  if (!done?.data) return;
  const { undoId, count } = done.data;
  const text = kind === "shuffleQueue" ? `Shuffled ${count} tracks` : `Cleared ${count} track${count === 1 ? "" : "s"}`;
  showToast(text, {
    durationMs: UNDO_TOAST_MS,
    action: {
      label: "Undo",
      run: () => {
        hideToast(text);
        void act({ kind: "undoQueue", undoId });
      },
    },
  });
}

export function QueueMenu({ count, class: className }: { count: number; class?: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const run = (kind: "shuffleQueue" | "clearQueue") => () => {
    close();
    void change(kind);
  };
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        size="xs"
        icon
        class={className}
        aria-label="More for the queue"
        title="More"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!connected.value}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis class="size-4" />
      </Button>
      {open && button.current && (
        <Menu anchor={button.current} onClose={close} widthPx={180}>
          <button
            type="button"
            role="menuitem"
            disabled={count < 2}
            class={cn(MENU_ITEM, "disabled:cursor-not-allowed disabled:opacity-50")}
            onClick={run("shuffleQueue")}
          >
            <Shuffle class="size-4 text-muted" /> Shuffle queue
          </button>
          <div class="-mx-1 my-1 border-t border-line" role="separator" />
          <button type="button" role="menuitem" class={cn(MENU_ITEM, "text-danger")} onClick={run("clearQueue")}>
            <Trash2 class="size-4" /> Clear queue
          </button>
        </Menu>
      )}
    </>
  );
}
