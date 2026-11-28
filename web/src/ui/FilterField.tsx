import { ListFilter, X } from "lucide-preact";
import { useRef } from "preact/hooks";
import { Button } from "./Button";

/**
 * A small field that narrows a list as you type, with "N of M" while it does.
 * Escape or × clears it.
 */
export function FilterField({
  value,
  onChange,
  label,
  matches,
  total,
  class: className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** How many items match; shown with `total` while filtering. */
  matches: number;
  total: number;
  class?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const filtering = value.trim() !== "";
  return (
    <div class={className}>
      <div class="relative">
        <ListFilter class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
        <input
          ref={input}
          type="text"
          value={value}
          placeholder="Filter…"
          aria-label={label}
          class="h-8 w-full rounded-lg border border-line bg-surface pr-24 pl-8 text-sm outline-none placeholder:text-muted/70 focus:border-accent/60"
          onInput={(e) => onChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !value) return;
            e.stopPropagation();
            onChange("");
          }}
        />
        <span class="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-1">
          {filtering && (
            <span class="text-xs text-muted tabular-nums" aria-live="polite">
              {matches.toLocaleString()} of {total.toLocaleString()}
            </span>
          )}
          {value && (
            <Button variant="ghost" size="xs" icon aria-label="Clear the filter" onClick={() => (onChange(""), input.current?.focus())}>
              <X class="size-4" />
            </Button>
          )}
        </span>
      </div>
    </div>
  );
}
