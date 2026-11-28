import { ChevronsRight } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { SKIP_LABELS, skippableAt } from "../lib/segments";
import { trackPosition } from "../net";
import { rights } from "../rights";
import { connected, sendControl, session } from "../store";
import { cn } from "../ui/cn";

const TICK_MS = 250;
/** How long a sent skip hides the button if the room's new state doesn't come. */
const PENDING_TIMEOUT_MS = 2000;

/**
 * "Skip intro" over the player's corner while the room is inside a SponsorBlock segment
 * (an intro, a sponsor read, a non-music part...). Nothing is skipped on its own: a click
 * jumps the whole room to the segment's end.
 */
export function SkipSegment() {
  const s = session.value;
  const current = s?.current;
  const segments = current?.segments;
  const playing = current?.pausedAtPositionSec == null;

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!segments || !playing) return;
    const id = window.setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => window.clearInterval(id);
  }, [segments, playing]);

  // A skip we sent, kept hidden until the server's new state arrives.
  const [sentFor, setSentFor] = useState<number | null>(null);
  const epoch = s?.epoch;
  useEffect(() => setSentFor(null), [epoch]);
  useEffect(() => {
    if (sentFor == null) return;
    const id = window.setTimeout(() => setSentFor(null), PENDING_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }, [sentFor]);

  // The label stays on the last segment's while fading out.
  const label = useRef("");

  // Stays mounted while the track has segments so it can fade in and out.
  if (!current || !segments || !rights.value.control) return null;
  const segment = skippableAt(segments, trackPosition(current));
  const show = !!segment && segment.startSec !== sentFor && connected.value;
  if (segment) label.current = SKIP_LABELS[segment.kind];

  return (
    <button
      type="button"
      aria-hidden={!show}
      tabIndex={show ? 0 : -1}
      data-testid="skip-segment"
      class={cn(
        "flex h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-bg/85 pr-3 pl-4 text-sm font-semibold shadow-xl shadow-black/50 backdrop-blur-sm transition duration-300 hover:border-muted/60 hover:bg-raised sm:h-11 sm:text-base",
        // Hidden, it takes no room, so nothing floats above an empty gap.
        show ? "pointer-events-auto translate-y-0 opacity-100" : "pointer-events-none absolute right-0 bottom-0 translate-y-2 opacity-0",
      )}
      onClick={() => {
        if (!segment) return;
        setSentFor(segment.startSec);
        sendControl({ kind: "skipSegment", startSec: segment.startSec });
      }}
    >
      {label.current}
      <ChevronsRight class="size-5" aria-hidden />
    </button>
  );
}
