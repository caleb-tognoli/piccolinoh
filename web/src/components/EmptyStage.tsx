import { Play, Search } from "lucide-preact";
import { canEdit } from "../playlists";
import { rights } from "../rights";
import { connected, fullscreen, sendControl, session } from "../store";
import { Button } from "../ui/Button";
import { openBox } from "../commandBox";

/** Covers the player when nothing is playing: how to start, or how to resume a stopped queue. */
export function EmptyStage() {
  const s = session.value;
  if (!s || s.current) return null;
  const next = s.queue[0];

  return (
    <div class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[radial-gradient(ellipse_at_center,var(--color-surface),var(--color-bg)_75%)] p-6 text-center">
      <picture>
        <source srcset="/piccolinoh-cutout.png" media="(prefers-reduced-motion: reduce)" />
        <img src="/piccolinoh-dance.webp" alt="" class="size-24 drop-shadow-xl sm:size-40" />
      </picture>
      {next ? (
        <>
          <div>
            <h1 class="font-semibold sm:text-lg">Stopped after the last video</h1>
            <p class="mt-1 text-xs text-muted sm:text-sm">
              Autoplay is off. Up next: <span class="text-ink">{next.title}</span>
            </p>
          </div>
          {rights.value.control && (
            <Button variant="primary" disabled={!connected.value} onClick={() => sendControl({ kind: "skip" })}>
              <Play class="size-4" fill="currentColor" /> Play next
            </Button>
          )}
        </>
      ) : (
        <NothingYet />
      )}
    </div>
  );
}

const CODE = "rounded bg-raised px-1.5 py-0.5 text-ink";
const HINT = "mx-auto mt-1 max-w-md text-balance text-xs text-muted sm:text-sm";
const SOURCES = "YouTube, SoundCloud and Vimeo play in sync for everyone here.";

/** An empty room: named browsers are sent to the search box; guests to Discord or their /join link. */
function NothingYet() {
  if (canEdit.value) {
    return (
      <>
        <div>
          <h1 class="font-semibold sm:text-lg">Nothing playing yet</h1>
          <p class={HINT}>
            Search or paste a link from the box at the top, or type <code class={CODE}>/play</code> in Discord.
          </p>
          <p class={HINT}>{SOURCES}</p>
        </div>
        {!fullscreen.value && (
          <Button variant="primary" disabled={!connected.value} onClick={() => openBox()}>
            <Search class="size-4" /> Find something to play
          </Button>
        )}
      </>
    );
  }
  return (
    <div>
      <h1 class="font-semibold sm:text-lg">Nothing playing yet</h1>
      <p class={HINT}>
        Type <code class={CODE}>/play</code> in Discord with a song or a link, or open your <code class={CODE}>/join</code> link to add from
        here.
      </p>
      <p class={HINT}>{SOURCES}</p>
    </div>
  );
}
