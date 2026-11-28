import { ChevronLeft, ChevronRight, CircleAlert, LoaderCircle, RotateCcw, X } from "lucide-preact";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Logo } from "./components/Logo";
import { Thumbnail } from "./components/Thumbnail";
import { formatListened } from "./lib/format";
import {
  coverage,
  fetchWrapped,
  formatDay,
  formatDayKey,
  formatHour,
  hours,
  isEmpty,
  type WrappedData,
  type WrappedResponse,
  WrappedError,
  type WrappedTrack,
  type WrappedYou,
} from "./lib/wrapped";
import { savedRooms } from "./savedRooms";
import { Button } from "./ui/Button";
import { cn } from "./ui/cn";

/** Backdrops, one per card in turn: warm to cool and back. */
const TONES = [
  "radial-gradient(120% 70% at 50% 0%, #b8603a 0%, #3a1d16 50%, #111215 100%)",
  "radial-gradient(120% 70% at 0% 0%, #b04a7a 0%, #3a1630 50%, #111215 100%)",
  "radial-gradient(120% 70% at 100% 0%, #6a55c9 0%, #241c45 50%, #111215 100%)",
  "radial-gradient(120% 70% at 50% 100%, #2f8f86 0%, #133430 50%, #111215 100%)",
  "radial-gradient(120% 70% at 0% 100%, #3f6fc4 0%, #172843 50%, #111215 100%)",
  "radial-gradient(120% 70% at 100% 100%, #c79a35 0%, #3d2f12 50%, #111215 100%)",
];

const SWIPE_PX = 50;

interface Card {
  id: string;
  body: JSX.Element;
}

/** A full-screen story of a server's or channel's month, quarter or year, from a /wrapped link. */
export function WrappedPage({ token }: { token: string }) {
  const [data, setData] = useState<WrappedResponse | null>(null);
  const [error, setError] = useState<{ message: string; retry: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    setError(null);
    const tokens = savedRooms.value.map((r) => r.token).filter((t): t is string => Boolean(t));
    fetchWrapped(token, tokens).then(
      (reply) => !stale && setData(reply),
      (err: unknown) =>
        !stale && setError({ message: err instanceof Error ? err.message : String(err), retry: !(err instanceof WrappedError) || err.retry }),
    );
    return () => {
      stale = true;
    };
  }, [token, attempt]);

  useEffect(() => {
    if (data) document.title = `Wrapped · ${data.wrapped.period.label} · piccolinoh`;
  }, [data]);

  if (error) {
    return (
      <Centered>
        <p role="alert" class="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-left text-sm text-danger">
          <CircleAlert class="mt-0.5 size-4 shrink-0" /> {error.message}
        </p>
        {error.retry ? (
          <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        ) : (
          <a href="#" class="text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
            Your rooms
          </a>
        )}
      </Centered>
    );
  }
  if (!data) {
    return (
      <Centered>
        <LoaderCircle class="size-6 animate-spin text-muted" aria-label="Loading" />
      </Centered>
    );
  }
  return <Story data={data} />;
}

function Centered({ children }: { children: ComponentChildren }) {
  return (
    <main class="grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_at_top,--theme(--color-accent/12%),transparent_60%)] p-6">
      <div class="flex w-full max-w-sm flex-col items-center gap-6 text-center">
        <Logo large />
        {children}
      </div>
    </main>
  );
}

function Story({ data }: { data: WrappedResponse }) {
  const [index, setIndex] = useState(0);
  const cards = useMemo(() => buildCards(data, () => setIndex(0)), [data]);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const last = cards.length - 1;
  const go = (delta: number) => setIndex((i) => Math.min(last, Math.max(0, i + delta)));

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      if (ev.key === "ArrowRight" || ev.key === " " || ev.key === "PageDown") go(1);
      else if (ev.key === "ArrowLeft" || ev.key === "PageUp") go(-1);
      else if (ev.key === "Home") setIndex(0);
      else if (ev.key === "End") setIndex(last);
      else return;
      ev.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);

  // Tapping the left third goes back, anywhere else forward; buttons and links keep their own clicks.
  const onClick = (ev: MouseEvent) => {
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    if ((ev.target as Element).closest("a, button")) return;
    const target = ev.currentTarget as HTMLElement;
    go(ev.clientX < target.clientWidth / 3 ? -1 : 1);
  };
  const onPointerDown = (ev: PointerEvent) => {
    swipe.current = { x: ev.clientX, y: ev.clientY };
  };
  const onPointerUp = (ev: PointerEvent) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start) return;
    const dx = ev.clientX - start.x;
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(ev.clientY - start.y)) return;
    swiped.current = true;
    go(dx < 0 ? 1 : -1);
  };

  const card = cards[index]!;
  const label = data.wrapped.period.label;
  return (
    <main
      class="fixed inset-0 touch-pan-y overflow-hidden text-ink transition-[background] duration-500 select-none"
      style={{ background: TONES[index % TONES.length] }}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      aria-roledescription="story"
      aria-label={`Wrapped · ${label}`}
    >
      <div class="absolute inset-x-0 top-0 z-10 flex flex-col gap-3 px-3 pt-3">
        <div class="flex gap-1" aria-hidden="true">
          {cards.map((c, i) => (
            <span key={c.id} class={cn("h-1 flex-1 rounded-full", i <= index ? "bg-white/90" : "bg-white/25")} />
          ))}
        </div>
        <div class="flex items-center justify-between gap-2">
          <Logo />
          <a
            href="#"
            aria-label="Close"
            class="grid size-9 place-items-center rounded-full text-white/80 hover:bg-white/10 hover:text-white"
          >
            <X class="size-5" />
          </a>
        </div>
      </div>

      <section
        key={card.id}
        aria-live="polite"
        class="absolute inset-0 flex items-center justify-center overflow-y-auto px-6 pt-24 pb-14 motion-safe:animate-[card-in_400ms_ease-out]"
      >
        <div class="w-full max-w-md">{card.body}</div>
      </section>

      {/* Wide screens get arrows too; the wrapper hides them, since the Button's own display class would win over `hidden`. */}
      <div class="hidden md:contents">
        <Button
          variant="ghost"
          icon
          aria-label="Previous"
          class="absolute top-1/2 left-4 -translate-y-1/2 text-white/70 hover:bg-white/10 hover:text-white disabled:invisible"
          disabled={index === 0}
          onClick={() => go(-1)}
        >
          <ChevronLeft class="size-6" />
        </Button>
        <Button
          variant="ghost"
          icon
          aria-label="Next"
          class="absolute top-1/2 right-4 -translate-y-1/2 text-white/70 hover:bg-white/10 hover:text-white disabled:invisible"
          disabled={index === last}
          onClick={() => go(1)}
        >
          <ChevronRight class="size-6" />
        </Button>
      </div>
      <p class="absolute inset-x-0 bottom-4 text-center text-xs text-white/50" aria-hidden="true">
        {index + 1} / {cards.length}
      </p>
    </main>
  );
}

// Card pieces

const KICKER = "text-xs font-semibold tracking-[0.2em] text-white/60 uppercase";
const HUGE = "text-6xl font-extrabold tracking-tight sm:text-7xl";
const BIG = "text-4xl font-bold tracking-tight text-balance sm:text-5xl";

function Kicker({ children }: { children: ComponentChildren }) {
  return <p class={KICKER}>{children}</p>;
}

function Dance({ class: className }: { class?: string }) {
  return (
    <picture>
      <source srcset="/piccolinoh-cutout.png" media="(prefers-reduced-motion: reduce)" />
      <img src="/piccolinoh-dance.webp" alt="" class={cn("drop-shadow-xl", className)} />
    </picture>
  );
}

const plural = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
const pct = (rate: number) => `${Math.round(rate * 100)}%`;

/** A listening time as a big number and its unit. */
function Duration({ sec, class: className }: { sec: number; class?: string }) {
  const n = sec < 3600 ? Math.round(sec / 60).toLocaleString() : hours(sec);
  const unit = sec < 3600 ? "min" : n === "1" ? "hour" : "hours";
  return (
    <p class={className}>
      <span class={HUGE}>{n}</span> <span class="text-2xl font-semibold text-white/80">{unit}</span>
    </p>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div class="rounded-xl bg-black/25 px-3 py-3 ring-1 ring-white/10">
      <p class="text-2xl font-bold">{value}</p>
      <p class="text-xs text-white/60">{label}</p>
    </div>
  );
}

function Ranked({ items }: { items: { key: string; main: ComponentChildren; side: string }[] }) {
  return (
    <ol class="flex flex-col gap-2">
      {items.map((item, i) => (
        <li key={item.key} class="flex items-baseline gap-3">
          <span class="w-5 shrink-0 text-right text-sm font-semibold text-white/50 tabular-nums">{i + 2}</span>
          <span class="min-w-0 flex-1 truncate">{item.main}</span>
          <span class="shrink-0 text-sm text-white/60">{item.side}</span>
        </li>
      ))}
    </ol>
  );
}

function TrackLine({ track }: { track: WrappedTrack }) {
  return (
    <span class="flex min-w-0 items-center gap-3">
      <Thumbnail videoId={track.videoId} class="w-16" />
      <span class="min-w-0">
        <span class="block truncate font-medium">{track.title}</span>
        <span class="block truncate text-sm text-white/60">{track.author}</span>
      </span>
    </span>
  );
}

function TopTracks({ title, tracks }: { title: string; tracks: (WrappedTrack & { plays: number })[] }) {
  const [first, ...rest] = tracks;
  if (!first) return null;
  return (
    <div class="flex flex-col gap-5">
      <Kicker>{title}</Kicker>
      <div class="flex flex-col gap-3">
        <Thumbnail videoId={first.videoId} class="w-full rounded-2xl shadow-2xl shadow-black/40 ring-1 ring-white/10" />
        <div>
          <p class="text-2xl leading-tight font-bold text-balance">{first.title}</p>
          <p class="text-white/70">
            {first.author} · {plural(first.plays, "play")}
          </p>
        </div>
      </div>
      {rest.length > 0 && (
        <ol class="flex flex-col gap-2">
          {rest.map((t, i) => (
            <li key={t.videoId} class="flex items-center gap-3">
              <span class="w-5 shrink-0 text-right text-sm font-semibold text-white/50 tabular-nums">{i + 2}</span>
              <span class="min-w-0 flex-1">
                <TrackLine track={t} />
              </span>
              <span class="shrink-0 text-sm text-white/60">{t.plays}×</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function TopList({
  title,
  items,
}: {
  title: string;
  items: { key: string; name: string; detail: string }[];
}) {
  const [first, ...rest] = items;
  if (!first) return null;
  return (
    <div class="flex flex-col gap-6">
      <Kicker>{title}</Kicker>
      <div>
        <p class={cn(BIG, "break-words")}>{first.name}</p>
        <p class="mt-1 text-white/70">{first.detail}</p>
      </div>
      {rest.length > 0 && <Ranked items={rest.map((r) => ({ key: r.key, main: r.name, side: r.detail }))} />}
    </div>
  );
}

function Moment({ kicker, title, detail, track }: { kicker: string; title: ComponentChildren; detail?: string; track?: WrappedTrack }) {
  return (
    <div class="flex flex-col gap-2 rounded-2xl bg-black/25 p-4 ring-1 ring-white/10">
      <Kicker>{kicker}</Kicker>
      {track ? <TrackLine track={track} /> : <p class="text-xl font-bold">{title}</p>}
      {detail && <p class="text-sm text-white/70">{detail}</p>}
    </div>
  );
}

// The cards

function buildCards(data: WrappedResponse, restart: () => void): Card[] {
  const w = data.wrapped;
  const zone = data.timeZone;
  const where = data.channelName ? `#${data.channelName}` : (data.guildName ?? "this server");
  const cards: Card[] = [{ id: "intro", body: <Intro data={data} where={where} /> }];

  if (isEmpty(w)) {
    cards.push({ id: "outro", body: <Outro w={w} where={where} restart={restart} /> });
    return cards;
  }

  cards.push({
    id: "totals",
    body: (
      <div class="flex flex-col gap-6">
        <Kicker>{w.running ? "So far" : "All together"}, {where} played</Kicker>
        <Duration sec={w.playedSec} />
        <p class="text-white/70">of music</p>
        <div class="grid grid-cols-3 gap-2 text-center">
          <Stat value={w.plays.toLocaleString()} label={w.plays === 1 ? "play" : "plays"} />
          <Stat value={w.tracks.toLocaleString()} label={w.tracks === 1 ? "track" : "different tracks"} />
          <Stat value={w.people.toLocaleString()} label={w.people === 1 ? "listener" : "listeners"} />
        </div>
      </div>
    ),
  });
  if (w.topTracks.length > 0) cards.push({ id: "tracks", body: <TopTracks title="Top songs" tracks={w.topTracks} /> });
  if (w.topArtists.length > 0) {
    cards.push({
      id: "artists",
      body: (
        <TopList
          title="Top artists"
          items={w.topArtists.map((a) => ({ key: a.name, name: a.name, detail: plural(a.plays, "play") }))}
        />
      ),
    });
  }
  if (w.topDjs.length > 0) {
    cards.push({
      id: "djs",
      body: (
        <TopList
          title="Top DJs"
          items={w.topDjs.map((d, i) => ({
            key: `${i}`,
            name: d.name,
            detail: `${plural(d.plays, "play")} queued${d.finishRate === undefined ? "" : ` · ${pct(d.finishRate)} finished`}`,
          }))}
        />
      ),
    });
  }
  if (w.topListeners.length > 0) {
    cards.push({
      id: "listeners",
      body: (
        <TopList
          title="Top listeners"
          items={w.topListeners.map((l, i) => ({ key: `${i}`, name: l.name, detail: formatListened(l.listenedSec) }))}
        />
      ),
    });
  }
  if (w.longestSession) {
    const s = w.longestSession;
    cards.push({
      id: "session",
      body: (
        <div class="flex flex-col gap-4">
          <Kicker>The longest session</Kicker>
          <Duration sec={(s.end - s.start) / 1000} />
          <p class="text-xl text-white/80">
            on {formatDay(s.start, zone, true)}: {plural(s.plays, "track")} with no break over 15 minutes
            {s.room ? ` in #${s.room}` : ""}.
          </p>
        </div>
      ),
    });
  }
  if (w.busiestDay || w.peakHour) {
    cards.push({
      id: "when",
      body: (
        <div class="flex flex-col gap-4">
          <Kicker>When the music played</Kicker>
          {w.busiestDay && (
            <Moment
              kicker="Busiest day"
              title={formatDayKey(w.busiestDay.day)}
              detail={`${formatListened(w.busiestDay.playedSec)} of music, ${plural(w.busiestDay.plays, "play")}`}
            />
          )}
          {w.peakHour && (
            <Moment
              kicker="Peak hour"
              title={`${formatHour(w.peakHour.hour)} – ${formatHour((w.peakHour.hour + 1) % 24)}`}
              detail={`${pct(w.peakHour.share)} of all the listening started then`}
            />
          )}
        </div>
      ),
    });
  }
  if (w.firstSong) {
    const f = w.firstSong;
    cards.push({
      id: "first",
      body: (
        <div class="flex flex-col gap-5">
          <Kicker>It all started with</Kicker>
          <Thumbnail videoId={f.videoId} class="w-full rounded-2xl shadow-2xl shadow-black/40 ring-1 ring-white/10" />
          <div>
            <p class="text-2xl leading-tight font-bold text-balance">{f.title}</p>
            <p class="text-white/70">{f.author}</p>
          </div>
          <p class="text-white/70">
            {f.addedBy ? `Queued by ${f.addedBy}` : "Played"} on {formatDay(f.startedAt, zone, true)}.
          </p>
        </div>
      ),
    });
  }
  if (w.mostSkipped || w.crowdPleaser || w.mostReplayed) {
    cards.push({
      id: "superlatives",
      body: (
        <div class="flex flex-col gap-4">
          <Kicker>And the awards go to</Kicker>
          {w.mostReplayed && (
            <Moment
              kicker="On repeat"
              title=""
              track={w.mostReplayed}
              detail={`${plural(w.mostReplayed.plays, "play")} on ${formatDayKey(w.mostReplayed.day, false)}`}
            />
          )}
          {w.crowdPleaser && (
            <Moment
              kicker="Crowd-pleaser"
              title={w.crowdPleaser.name}
              detail={`${pct(w.crowdPleaser.finishRate)} of their ${w.crowdPleaser.ended} picks played to the end`}
            />
          )}
          {w.mostSkipped && (
            <Moment kicker="Most skipped" title="" track={w.mostSkipped} detail={`Skipped ${w.mostSkipped.skips} times`} />
          )}
        </div>
      ),
    });
  }
  if (data.you) cards.push(...youCards(data.you, w));
  cards.push({ id: "outro", body: <Outro w={w} where={where} restart={restart} /> });
  return cards;
}

function youCards(you: WrappedYou, w: WrappedData): Card[] {
  const cards: Card[] = [];
  const nothing = you.listenedSec === 0 && you.heard === 0 && you.queued === 0;
  cards.push({
    id: "you",
    body: (
      <div class="flex flex-col gap-5">
        <Kicker>Your {w.period.label}, {you.name}</Kicker>
        {nothing ? (
          <p class={BIG}>You weren't around for this one.</p>
        ) : (
          <>
            <div>
              <Duration sec={you.listenedSec} />
              <p class="text-white/70">listened, with the room open</p>
            </div>
            {you.rank && (
              <p class="text-2xl font-bold">
                #{you.rank.place} <span class="font-normal text-white/70">of {plural(you.rank.of, "listener")}</span>
              </p>
            )}
            <div class="grid grid-cols-3 gap-2 text-center">
              <Stat value={you.heard.toLocaleString()} label={you.heard === 1 ? "play heard" : "plays heard"} />
              <Stat value={you.queued.toLocaleString()} label="queued" />
              <Stat value={you.skips.toLocaleString()} label={you.skips === 1 ? "skip" : "skips"} />
            </div>
          </>
        )}
        {you.optedOut && <p class="text-sm text-white/60">You're left out of stats with /privacy: this is only what was recorded before.</p>}
      </div>
    ),
  });
  if (you.topTracks.length > 0) cards.push({ id: "you-tracks", body: <TopTracks title="Your top songs" tracks={you.topTracks} /> });
  if (you.topArtists.length > 0) {
    cards.push({
      id: "you-artists",
      body: (
        <TopList
          title="Your top artists"
          items={you.topArtists.map((a) => ({ key: a.name, name: a.name, detail: plural(a.plays, "play") }))}
        />
      ),
    });
  }
  return cards;
}

function Intro({ data, where }: { data: WrappedResponse; where: string }) {
  const w = data.wrapped;
  const covered = coverage(w, data.timeZone);
  return (
    <div class="flex flex-col items-center gap-5 text-center">
      <Dance class="size-36 sm:size-44" />
      <div class="flex flex-col items-center gap-2">
        <Kicker>Wrapped</Kicker>
        <h1 class={HUGE}>{w.period.label}</h1>
        <p class="text-lg text-white/80">
          {where}
          {data.channelName && data.guildName ? <span class="text-white/50"> · {data.guildName}</span> : null}
        </p>
        {covered && <p class="rounded-full bg-black/30 px-3 py-1 text-xs text-white/70 ring-1 ring-white/10">{covered}</p>}
      </div>
      <p class="text-sm text-white/50">
        Tap to start<span class="hidden md:inline">, or use the arrow keys</span>
      </p>
    </div>
  );
}

function Outro({ w, where, restart }: { w: WrappedData; where: string; restart: () => void }) {
  const empty = isEmpty(w);
  return (
    <div class="flex flex-col items-center gap-5 text-center">
      <Dance class="size-32 sm:size-40" />
      <div>
        <p class={BIG}>{empty ? "Nothing played yet" : "That's a wrap"}</p>
        <p class="mt-2 text-white/70">
          {empty
            ? `No music in ${where} ${w.running ? "so far" : "in " + w.period.label}. Queue something with /play.`
            : `${w.period.label} in ${where}${w.running ? ", so far" : ""}.`}
        </p>
      </div>
      <div class="flex flex-wrap justify-center gap-2">
        {!empty && (
          <Button variant="secondary" onClick={restart}>
            <RotateCcw class="size-4" /> Watch again
          </Button>
        )}
        <a href="#" class="inline-flex h-10 items-center rounded-full bg-accent px-4 font-medium text-accent-ink hover:bg-accent-strong">
          Your rooms
        </a>
      </div>
    </div>
  );
}
