import { History, X } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { anniversary, clock, dismissAnniversary, findAnniversary, namesLabel, replaySession, sessionLabel } from "../lib/pastSessions";
import { canEdit } from "../playlists";
import type { SerializedSession } from "../protocol";
import { rights } from "../rights";
import { connected } from "../store";
import { Button } from "../ui/Button";

function Banner({ children }: { children: ComponentChildren }) {
  return (
    <div class="mb-3 flex min-h-10 items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 py-1.5 pr-1.5 pl-3 text-sm">
      <History class="size-4 shrink-0 text-accent" aria-hidden />
      {children}
    </div>
  );
}

/** The session the room is replaying (the newest one among what's playing and queued), if any. */
export function replayingFrom(s: SerializedSession | null | undefined): number | undefined {
  if (!s) return undefined;
  const starts = [s.current, ...s.queue].flatMap((t) => (t?.replay ? [t.replay.sessionStartMs] : []));
  return starts.length > 0 ? Math.max(...starts) : undefined;
}

/** Over the queue while a past session is being replayed. */
export function ReplayingBanner({ session }: { session: SerializedSession | null | undefined }) {
  const startMs = replayingFrom(session);
  if (startMs === undefined) return null;
  return (
    <Banner>
      <span class="min-w-0 py-1">
        Replaying the session from <strong class="font-semibold">{sessionLabel(startMs)}</strong>
      </span>
    </Banner>
  );
}

/** "One year ago today": a session from this day last year, until dismissed for the day or while it's replayed. */
export function AnniversaryBanner({ session }: { session: SerializedSession | null | undefined }) {
  const online = connected.value;
  useEffect(() => {
    if (online) void findAnniversary();
  }, [online]);
  const s = anniversary.value;
  if (!s || replayingFrom(session) === s.startMs) return null;
  const people = namesLabel(s.people, s.peopleCount);
  return (
    <Banner>
      <span class="min-w-0 flex-1 py-1">
        <strong class="font-semibold">One year ago today</strong>
        <span class="text-muted">
          {" "}
          · {s.tracks} tracks from {clock(s.startMs)}
          {people ? ` · ${people}` : ""}
        </span>
      </span>
      {canEdit.value && rights.value.dj && (
        <Button variant="primary" size="xs" disabled={!online} onClick={() => void replaySession(s)}>
          Replay
        </Button>
      )}
      <Button variant="ghost" size="xs" icon aria-label="Hide for today" title="Hide for today" onClick={dismissAnniversary}>
        <X class="size-4" />
      </Button>
    </Banner>
  );
}
