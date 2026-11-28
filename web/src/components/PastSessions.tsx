import { ArrowLeft, History } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import { formatLength } from "../lib/format";
import { clock, endLabel, replaySession, sessionLabel, sessionSummary } from "../lib/pastSessions";
import { canEdit, request } from "../playlists";
import type { PastSession, PastSessionDetail } from "../protocol";
import { rights } from "../rights";
import { connected } from "../store";
import { Button } from "../ui/Button";
import { ROW_ACTIONS } from "../ui/rowActions";
import { Thumbnail } from "./Thumbnail";

/**
 * The server's past listening sessions, under the queue, newest first: the
 * list, or one session opened in place with its tracks and how each went.
 * Replaying one replaces the queue. Fetched when shown, not live.
 */
export function PastSessions() {
  const [openSession, setOpenSession] = useState<PastSession | null>(null);
  return (
    <section class="rounded-xl border border-line bg-surface p-4">
      {openSession ? <Detail session={openSession} onBack={() => setOpenSession(null)} /> : <List onOpen={setOpenSession} />}
    </section>
  );
}

function Heading() {
  return <h2 class="flex items-center gap-2 text-xs font-semibold tracking-wider text-muted uppercase">Past sessions</h2>;
}

function ReplayButton({ session, look = "ghost" }: { session: PastSession; look?: "ghost" | "primary" }) {
  if (!canEdit.value || !rights.value.dj) return null;
  return (
    <Button
      variant={look}
      size={look === "primary" ? "sm" : "xs"}
      title="Replace the queue with this session and start it now"
      disabled={!connected.value}
      onClick={() => void replaySession(session)}
    >
      Replay
    </Button>
  );
}

function List({ onOpen }: { onOpen: (s: PastSession) => void }) {
  const [sessions, setSessions] = useState<PastSession[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const online = connected.value;

  async function load(beforeMs?: number): Promise<void> {
    setLoading(true);
    const reply = await request<{ sessions: PastSession[]; more: boolean }>({
      kind: "pastSessions",
      ...(beforeMs === undefined ? {} : { beforeMs }),
    });
    setLoading(false);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    setError(null);
    const page = reply.data?.sessions ?? [];
    setSessions((shown) => (beforeMs === undefined ? page : [...(shown ?? []), ...page]));
    setMore(reply.data?.more ?? false);
  }

  useEffect(() => {
    if (online) void load();
  }, [online]);

  return (
    <>
      <div class="flex min-h-8 items-center gap-2">
        <Heading />
      </div>
      {error ? (
        <p class="mt-2 text-sm text-muted">{error}</p>
      ) : sessions === null ? (
        <p class="mt-2 text-sm text-muted">Loading…</p>
      ) : sessions.length === 0 ? (
        <p class="mt-2 text-sm text-muted">
          No past sessions yet. Once music has stopped for 4 hours, what played before (3 tracks or more) shows up here to
          replay.
        </p>
      ) : (
        <ul class="scroll-thin -mx-2 mt-2 flex max-h-80 flex-col gap-0.5 overflow-y-auto overscroll-contain">
          {sessions.map((s) => (
            <li key={s.id} class="group relative flex items-center gap-1 rounded-lg pr-1 hover:bg-raised">
              <button
                type="button"
                class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left"
                onClick={() => onOpen(s)}
              >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-raised text-muted group-hover:bg-surface">
                  <History class="size-4" />
                </span>
                <span class="min-w-0">
                  <span class="block truncate text-sm font-medium">{sessionLabel(s.startMs)}</span>
                  <span class="block truncate text-xs text-muted tabular-nums">{sessionSummary(s)}</span>
                </span>
              </button>
              <div class={ROW_ACTIONS}>
                <ReplayButton session={s} />
              </div>
            </li>
          ))}
          {more && (
            <li>
              <Button
                variant="ghost"
                size="sm"
                class="w-full"
                disabled={loading || !online}
                onClick={() => void load(sessions.at(-1)!.startMs)}
              >
                Show more
              </Button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}

function Detail({ session, onBack }: { session: PastSession; onBack: () => void }) {
  const [detail, setDetail] = useState<PastSessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const online = connected.value;

  useEffect(() => {
    if (!online) return;
    let stale = false;
    void request<PastSessionDetail>({ kind: "pastSession", id: session.id }).then((reply) => {
      if (stale) return;
      if (reply.ok) setDetail(reply.data ?? null);
      else setError(reply.error);
    });
    return () => {
      stale = true;
    };
  }, [session.id, online]);

  return (
    <>
      <div class="flex min-h-8 items-center gap-1">
        <Button variant="ghost" size="sm" icon aria-label="Back to past sessions" title="Back" onClick={onBack}>
          <ArrowLeft class="size-4" />
        </Button>
        <h2 class="min-w-0 flex-1 truncate pl-1.5 font-semibold">{sessionLabel(session.startMs)}</h2>
        <ReplayButton session={session} look="primary" />
      </div>
      <p class="mt-1 pl-1 text-xs text-muted tabular-nums">{sessionSummary(session)}</p>
      {error ? (
        <p class="mt-3 text-sm text-muted">{error}</p>
      ) : !detail ? (
        <p class="mt-3 text-sm text-muted">Loading…</p>
      ) : (
        <ol class="scroll-thin -mx-2 mt-3 flex max-h-[min(28rem,60dvh)] flex-col gap-0.5 overflow-y-auto overscroll-contain">
          {detail.tracks.map((track, index) => {
            const moment = track.replay;
            const end = moment && endLabel(moment);
            return (
              <li key={`${index}-${track.videoId}`} data-track-row class="flex items-center gap-1 rounded-lg py-1.5 pr-1 pl-0.5 hover:bg-raised">
                <span class="flex w-16 shrink-0 justify-center text-xs whitespace-nowrap text-muted tabular-nums">{moment ? clock(moment.atMs) : index + 1}</span>
                <Thumbnail videoId={track.videoId} class="pointer-events-none ml-1 w-20" />
                <div class="ml-2 min-w-0 flex-1">
                  <p class="truncate text-sm font-medium" title={track.title}>
                    {track.title}
                  </p>
                  <p class="truncate text-xs text-muted">
                    {track.author} · <span class="tabular-nums">{formatLength(track.durationSec)}</span>
                    {track.addedBy ? ` · ${track.addedBy.name}` : ""}
                  </p>
                  {end && <p class="truncate text-xs text-muted/80 italic">{end}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
