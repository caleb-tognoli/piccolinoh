// The centered search and command box. Typed text searches YouTube or takes a
// link (named people only); a leading "/" lists the Discord bot's commands instead, Discord-style, and a picked one is filled in with
// CommandForm. Opened from the header, "/" and Ctrl+K, the empty stage, and a
// playlist's "+ Add songs" (which adds there, with no commands).
import { ListMusic, LoaderCircle, Search, X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { box, type BoxTarget, closeBox, commands, loadCommands } from "../commandBox";
import { formatLength } from "../lib/format";
import { act, canEdit, request } from "../playlists";
import type { SiteCommand, Track } from "../protocol";
import { connected, showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { AddToPlaylist, noteRecentPlaylist, saveToPlaylist } from "./AddToPlaylist";
import { CommandForm } from "./CommandForm";
import { QueueButton } from "./QueueButton";
import { Thumbnail } from "./Thumbnail";

/** Typed searches wait for this pause and this many characters; Enter searches at once. */
const DEBOUNCE_MS = 600;
const MIN_CHARS = 3;

/**
 * A result's buttons float over the right end of its row, on a fading backdrop, while the row is
 * hovered or focused (or one of their menus is open), so titles get the full width at rest.
 * `invisible` rather than transparent, so hidden buttons can't be clicked; touch screens, with no
 * hover, keep them in the row.
 */
const RESULT_ACTIONS = cn(
  "pointer-events-none absolute inset-y-0 right-0 flex items-center gap-1 rounded-r-md bg-linear-to-l from-raised from-75% to-transparent pr-1 pl-6 *:pointer-events-auto",
  "invisible group-hover:visible group-focus-within:visible has-[[aria-expanded=true]]:visible",
  "pointer-coarse:visible pointer-coarse:static pointer-coarse:bg-none pointer-coarse:p-0",
);

const isLink = (text: string) => /^(https?:\/\/|spotify:)/i.test(text.trim());

type Results =
  | { kind: "videos"; tracks: Track[] }
  | { kind: "collection"; label: string; query: string };

/** "artist count?": a command's options, optional ones marked. */
function usage(command: SiteCommand): string {
  return command.options.map((o) => (o.required ? o.name : `${o.name}?`)).join(" ");
}

/** Commands matching what's typed after "/": names starting with it first, then ones containing it. */
function matching(all: SiteCommand[], typed: string): SiteCommand[] {
  const q = typed.trim().toLowerCase();
  const starts = all.filter((c) => c.name.startsWith(q));
  return [...starts, ...all.filter((c) => !starts.includes(c) && c.name.includes(q))];
}

/** The command `text` names in full, followed by a space ("/seek 1:23"), and what follows. */
function namedIn(all: SiteCommand[], text: string): { command: SiteCommand; rest: string } | undefined {
  const typed = text.slice(1);
  const command = [...all].sort((a, b) => b.name.length - a.name.length).find((c) => typed.toLowerCase().startsWith(`${c.name} `));
  return command && { command, rest: typed.slice(command.name.length + 1) };
}

export function CommandBox() {
  const open = box.value;
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-label={open?.target.kind === "playlist" ? `Add songs to ${open.target.name}` : "Search or run a command"}
      class="mx-auto mt-[10dvh] mb-auto w-[min(40rem,calc(100vw-2rem))] overflow-visible rounded-xl border border-line bg-surface p-0 text-ink shadow-2xl shadow-black/60 backdrop:bg-black/60"
      onClose={closeBox}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> itself.
        if (e.target === e.currentTarget) closeBox();
      }}
    >
      {open && <BoxBody key={open.seq} target={open.target} initial={open.text} />}
    </dialog>
  );
}

function BoxBody({ target, initial }: { target: BoxTarget; initial: string }) {
  const [text, setText] = useState(initial);
  const [picked, setPicked] = useState<{ command: SiteCommand; rest: string } | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [results, setResults] = useState<{ query: string; results: Results } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const inFlight = useRef<string | null>(null);
  const wanted = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const editable = canEdit.value;
  const allowsCommands = target.kind === "queue";
  const commandMode = allowsCommands && text.startsWith("/");
  // Guests see only the commands they may run.
  const available = (commands.value ?? []).filter((c) => editable || !c.named);
  const listed = commandMode ? matching(available, text.slice(1)) : [];

  useEffect(() => {
    if (allowsCommands) void loadCommands();
    return () => window.clearTimeout(timer.current);
  }, []);

  // "/seek " typed in full picks the command.
  useEffect(() => {
    if (!commandMode || picked) return;
    const named = namedIn(available, text);
    if (named) setPicked(named);
  }, [text, commands.value]);

  // Runs the latest wanted query, one request at a time; answers to older queries are dropped.
  const run = async () => {
    const query = wanted.current;
    if (!query || inFlight.current) return;
    inFlight.current = query;
    setBusy(true);
    const reply = await request<Results>({ kind: "lookup", query });
    inFlight.current = null;
    if (wanted.current === query) {
      setBusy(false);
      if (reply.ok && reply.data) {
        setResults({ query, results: reply.data });
        setError(null);
        setAdded(new Set());
      } else if (!reply.ok) {
        setError(reply.error);
      }
    } else {
      void run();
    }
  };

  const lookup = (query: string, now: boolean) => {
    window.clearTimeout(timer.current);
    const q = query.trim();
    if (!editable || (allowsCommands && q.startsWith("/")) || !q || (!now && !isLink(q) && q.length < MIN_CHARS)) {
      wanted.current = null;
      return;
    }
    if (results?.query === q) return;
    wanted.current = q;
    if (now || isLink(q)) void run();
    else timer.current = window.setTimeout(() => void run(), DEBOUNCE_MS);
  };

  const clear = () => {
    window.clearTimeout(timer.current);
    wanted.current = null;
    setText("");
    setResults(null);
    setError(null);
    setBusy(false);
    input.current?.focus();
  };

  const addVideo = async (track: Track, next: boolean) => {
    if (target.kind === "playlist") {
      if (await saveToPlaylist(target.playlistId, [track.videoId])) setAdded((s) => new Set(s).add(track.videoId));
      return;
    }
    const done = await act({ kind: "enqueueVideo", videoId: track.videoId, next });
    if (!done) return;
    setAdded((s) => new Set(s).add(track.videoId));
    showToast(next ? `“${track.title}” plays next` : `Queued “${track.title}”`, { durationMs: 2500 });
  };

  const addCollection = async (query: string, label: string, next: boolean, shuffle = false) => {
    setBusy(true);
    const done = await act<{ added: number; name?: string; dropped?: string; duplicates?: number }>({
      kind: "addCollection",
      query,
      next,
      shuffle,
      playlistId: target.kind === "playlist" ? target.playlistId : null,
    });
    setBusy(false);
    if (!done?.data) return;
    const { added: count, name, dropped, duplicates } = done.data;
    if (target.kind === "playlist") noteRecentPlaylist(target.playlistId);
    const what = name ? `“${name}”` : label;
    const notes = [duplicates ? `${duplicates} already in it` : "", dropped ?? ""].filter(Boolean).join(" · ");
    const head =
      target.kind === "playlist"
        ? `Added ${count} track${count === 1 ? "" : "s"} from ${what}`
        : `Queued ${count} track${count === 1 ? "" : "s"} from ${what}${next ? " to play next" : ""}${shuffle ? ", shuffled" : ""}`;
    showToast(notes ? `${head} · ${notes}` : head, { durationMs: 4000 });
    closeBox();
  };

  const pick = (command: SiteCommand) => setPicked({ command, rest: "" });

  if (picked) {
    return (
      <div class="p-3">
        <CommandForm
          command={picked.command}
          initial={picked.rest}
          onBack={() => {
            setText(`/${picked.command.name}`);
            setPicked(null);
            window.setTimeout(() => input.current?.focus());
          }}
          onDone={closeBox}
        />
      </div>
    );
  }

  const shown = results?.results;
  const verb = target.kind === "playlist" ? `Add to ${target.name}` : "Queue";
  const placeholder =
    target.kind === "playlist"
      ? `Add to ${target.name}: search or paste a link`
      : editable
        ? "Search, paste a link, or type / for commands"
        : "Type / for commands";

  return (
    <>
      <form
        class="relative"
        onSubmit={(e) => {
          e.preventDefault();
          if (commandMode) {
            const command = listed[highlight];
            if (command) pick(command);
            return;
          }
          const q = text.trim();
          // Enter adds the top result once it's showing; otherwise it searches now.
          if (results?.query === q && shown) {
            if (shown.kind === "videos" && shown.tracks[0]) void addVideo(shown.tracks[0], false);
            if (shown.kind === "collection") void addCollection(shown.query, shown.label, false);
          } else {
            lookup(q, true);
          }
        }}
      >
        <Search class="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted" />
        <input
          ref={input}
          type="text"
          value={text}
          autoFocus
          placeholder={placeholder}
          aria-label={placeholder}
          role={commandMode ? "combobox" : undefined}
          aria-expanded={commandMode ? listed.length > 0 : undefined}
          aria-controls={commandMode ? "box-commands" : undefined}
          aria-activedescendant={commandMode && listed[highlight] ? `box-command-${highlight}` : undefined}
          disabled={!connected.value}
          class="h-12 w-full rounded-t-xl bg-transparent pr-12 pl-11 text-base outline-none placeholder:text-muted/70"
          onInput={(e) => {
            const value = e.currentTarget.value;
            setText(value);
            setHighlight(0);
            lookup(value, false);
            if (!value.trim()) {
              setResults(null);
              setError(null);
            }
          }}
          onKeyDown={(e) => {
            if (!commandMode || listed.length === 0) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setHighlight((h) => (h + step + listed.length) % listed.length);
            } else if (e.key === "Tab" && !e.shiftKey) {
              e.preventDefault();
              pick(listed[highlight]!);
            }
          }}
        />
        <span class="absolute top-1/2 right-2 -translate-y-1/2">
          {busy ? (
            <LoaderCircle class="mr-2 size-4 animate-spin text-muted" aria-label="Searching" />
          ) : text ? (
            <Button variant="ghost" size="sm" icon aria-label="Clear" onClick={clear}>
              <X class="size-4" />
            </Button>
          ) : (
            <Button variant="ghost" size="sm" icon aria-label="Close" onClick={closeBox}>
              <X class="size-4" />
            </Button>
          )}
        </span>
      </form>

      <div class="scroll-thin max-h-[min(28rem,60dvh)] overflow-y-auto overscroll-contain border-t border-line p-1 empty:hidden">
        {commandMode ? (
          commands.value === null ? (
            <p class="px-3 py-2 text-sm text-muted">Loading commands…</p>
          ) : listed.length === 0 ? (
            <p class="px-3 py-2 text-sm text-muted">No command called “{text.slice(1).trim()}”.</p>
          ) : (
            <ul id="box-commands" role="listbox" aria-label="Commands">
              {listed.map((command, i) => (
                <li
                  key={command.name}
                  id={`box-command-${i}`}
                  role="option"
                  aria-selected={i === highlight}
                  class={cn(
                    "flex cursor-pointer items-baseline gap-2 rounded-md px-3 py-1.5",
                    i === highlight ? "bg-raised" : "hover:bg-raised",
                  )}
                  onMouseMove={() => setHighlight(i)}
                  onClick={() => pick(command)}
                >
                  <span class="shrink-0 text-sm font-semibold">/{command.name}</span>
                  <span class="shrink-0 text-xs text-muted">{usage(command)}</span>
                  <span class="min-w-0 truncate text-xs text-muted">{command.description}</span>
                </li>
              ))}
            </ul>
          )
        ) : !editable ? (
          <p class="px-3 py-2 text-sm text-muted">
            Type <code class="rounded bg-raised px-1.5 py-0.5 text-ink">/</code> for what you can do from here. To add songs,
            open your <code class="rounded bg-raised px-1.5 py-0.5 text-ink">/join</code> link from Discord.
          </p>
        ) : (
          <>
            {error && <p class="px-3 py-1.5 text-sm text-danger">{error}</p>}
            {!shown && !error && (
              <p class="px-3 py-2 text-sm text-muted">
                YouTube searches; YouTube, SoundCloud, Vimeo and Spotify links.
                {allowsCommands && (
                  <>
                    {" "}
                    Type <code class="rounded bg-raised px-1.5 py-0.5 text-ink">/</code> for commands.
                  </>
                )}
              </p>
            )}

            {shown?.kind === "collection" && (
              <div class="flex items-center gap-3 rounded-md px-2 py-1.5">
                <ListMusic class="size-5 shrink-0 text-muted" />
                <p class="min-w-0 flex-1 truncate text-sm font-medium" title="Its videos are looked up when you add it">
                  {shown.label}
                </p>
                <QueueButton
                  label={target.kind === "playlist" ? "Add all" : "Queue all"}
                  extras={target.kind === "playlist" ? [] : ["next", "shuffled"]}
                  disabled={busy}
                  onAdd={({ next, shuffle }) => void addCollection(shown.query, shown.label, next, shuffle)}
                />
              </div>
            )}

            {shown?.kind === "videos" &&
              (shown.tracks.length === 0 ? (
                <p class="px-3 py-1.5 text-sm text-muted">No results.</p>
              ) : (
                <ul class="flex flex-col gap-0.5" aria-label="Results">
                  {shown.tracks.map((track) => {
                    const done = added.has(track.videoId);
                    return (
                      <li
                        key={track.videoId}
                        class="group relative flex items-center gap-1 rounded-md pr-1 hover:bg-raised focus-within:bg-raised has-[[aria-expanded=true]]:bg-raised"
                      >
                        <button
                          type="button"
                          class="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md p-1 text-left"
                          title={`${verb}: ${track.title}`}
                          onClick={() => void addVideo(track, false)}
                        >
                          <Thumbnail videoId={track.videoId} class="w-16" />
                          <span class="min-w-0">
                            <span class="line-clamp-2 text-sm leading-snug">{track.title}</span>
                            <span class="block truncate text-xs text-muted">
                              {track.author} · <span class="tabular-nums">{formatLength(track.durationSec)}</span>
                            </span>
                          </span>
                        </button>
                        <div class={RESULT_ACTIONS}>
                          <QueueButton
                            label={target.kind === "playlist" ? "Add" : "Queue"}
                            extras={target.kind === "playlist" ? [] : ["next"]}
                            done={done}
                            title={`${verb}: ${track.title}`}
                            onAdd={({ next }) => void addVideo(track, next)}
                          />
                          {target.kind === "queue" && <AddToPlaylist videoIds={[track.videoId]} look="secondary" />}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ))}
          </>
        )}
      </div>
    </>
  );
}
