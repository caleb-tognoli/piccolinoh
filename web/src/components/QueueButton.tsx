import { Check, ChevronDown, Plus, Shuffle, SkipForward } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import { connected } from "../store";
import { cn } from "../ui/cn";
import { Menu, MENU_ITEM } from "../ui/Menu";

export type QueueHow = { next: boolean; shuffle: boolean };

/** What the arrow offers besides the main action: playing next, and (for many tracks) shuffled. */
type Extra = "next" | "shuffled";

const looks = {
  primary: "bg-accent text-accent-ink hover:bg-accent-strong",
  secondary: "bg-raised text-ink border border-line hover:border-muted/60",
} as const;

const sizes = {
  xs: { main: "h-7 pl-2 pr-2.5 text-xs gap-1", arrow: "h-7 w-6", icon: "size-3.5" },
  sm: { main: "h-8 pl-2.5 pr-3 text-sm gap-1.5", arrow: "h-8 w-7", icon: "size-4" },
} as const;

/**
 * The add button used wherever something can be added: "+ Queue" with an
 * arrow for Next and Shuffled, or a plain "+ Add" when there's nothing else to
 * pick. `done` swaps the plus for a tick.
 */
export function QueueButton({
  label = "Queue",
  extras = ["next"],
  onAdd,
  look = "secondary",
  size = "xs",
  done = false,
  disabled = false,
  title,
  class: className,
}: {
  label?: ComponentChildren;
  extras?: Extra[];
  onAdd: (how: QueueHow) => void;
  look?: keyof typeof looks;
  size?: keyof typeof sizes;
  done?: boolean;
  disabled?: boolean;
  /** Says what gets added, for screen readers and the tooltip. */
  title?: string;
  class?: string;
}) {
  const [open, setOpen] = useState(false);
  const arrow = useRef<HTMLButtonElement>(null);
  const off = disabled || !connected.value;
  const s = sizes[size];
  const base =
    "inline-flex shrink-0 cursor-pointer items-center justify-center font-medium transition-colors select-none disabled:cursor-not-allowed disabled:opacity-50";
  const split = extras.length > 0;

  return (
    <div class={cn("inline-flex shrink-0", className)}>
      <button
        type="button"
        class={cn(base, looks[look], s.main, split ? "rounded-l-lg" : "rounded-lg")}
        disabled={off}
        title={title}
        aria-label={title}
        onClick={() => onAdd({ next: false, shuffle: false })}
      >
        {done ? <Check class={s.icon} /> : <Plus class={s.icon} />}
        {label}
      </button>
      {split && (
        <button
          ref={arrow}
          type="button"
          class={cn(
            base,
            looks[look],
            s.arrow,
            "rounded-r-lg",
            look === "primary" ? "border-l border-accent-ink/25" : "-ml-px",
          )}
          disabled={off}
          aria-label="More ways to add"
          title="More ways to add"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChevronDown class={s.icon} />
        </button>
      )}
      {open && arrow.current && (
        <ExtrasMenu
          anchor={arrow.current}
          extras={extras}
          onClose={() => setOpen(false)}
          onPick={(how) => {
            setOpen(false);
            onAdd(how);
          }}
        />
      )}
    </div>
  );
}

function ExtrasMenu({
  anchor,
  extras,
  onClose,
  onPick,
}: {
  anchor: HTMLElement;
  extras: Extra[];
  onClose: () => void;
  onPick: (how: QueueHow) => void;
}) {
  return (
    <Menu anchor={anchor} onClose={onClose}>
      {extras.includes("next") && (
        <button type="button" role="menuitem" class={MENU_ITEM} onClick={() => onPick({ next: true, shuffle: false })}>
          <SkipForward class="size-4 text-muted" /> Next
        </button>
      )}
      {extras.includes("shuffled") && (
        <button type="button" role="menuitem" class={MENU_ITEM} onClick={() => onPick({ next: false, shuffle: true })}>
          <Shuffle class="size-4 text-muted" /> Shuffled
        </button>
      )}
    </Menu>
  );
}
