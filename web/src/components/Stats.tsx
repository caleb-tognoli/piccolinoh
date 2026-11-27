import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { formatListened } from "../lib/format";
import { canEdit, request } from "../playlists";
import type { PersonalStats, ServerStats, StatsArtist, StatsPeriod, StatsTrack } from "../protocol";
import { connected } from "../store";
import { cn } from "../ui/cn";
import { Thumbnail } from "./Thumbnail";

type Scope = "server" | "me";

const PERIODS: { value: StatsPeriod; label: string; long: string }[] = [
  { value: "week", label: "7d", long: "last 7 days" },
  { value: "month", label: "30d", long: "last 30 days" },
  { value: "year", label: "1y", long: "last 365 days" },
  { value: "all", label: "All", long: "all time" },
];

const count = (n: number) => n.toLocaleString();
const plural = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
const percent = (rate: number | undefined) => (rate === undefined ? undefined : `${Math.round(rate * 100)}% finished`);

/**
 * Listening stats from the bot's play log, under the playlists: the server's for
 * everyone, and your own for named browsers. Fetched when shown or switched, not live.
 */
export function Stats() {
  const [scope, setScope] = useState<Scope>("server");
  const [period, setPeriod] = useState<StatsPeriod>("month");
  const [stats, setStats] = useState<ServerStats | PersonalStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const named = canEdit.value;
  const shownScope = named ? scope : "server";
  const online = connected.value;

  useEffect(() => {
    if (!online) return;
    let stale = false;
    setLoading(true);
    void request<ServerStats | PersonalStats>({ kind: "stats", scope: shownScope, period }).then((reply) => {
      if (stale) return;
      setLoading(false);
      if (reply.ok && reply.data) {
        setStats(reply.data);
        setError(null);
      } else {
        setError(reply.ok ? "No stats came back." : reply.error);
      }
    });
    return () => {
      stale = true;
    };
  }, [shownScope, period, online]);

  const long = PERIODS.find((p) => p.value === period)!.long;

  return (
    <section class="rounded-xl border border-line bg-surface p-4" aria-busy={loading}>
      <div class="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
        <h2 class="text-xs font-semibold tracking-wider text-muted uppercase">Stats</h2>
        {named && (
          <Pills
            label="Whose stats"
            value={scope}
            onChange={setScope}
            options={[
              { value: "server", label: "Server" },
              { value: "me", label: "You" },
            ]}
          />
        )}
        <Pills class="ml-auto" label="Period" value={period} onChange={setPeriod} options={PERIODS} />
      </div>
      <div class={cn("transition-opacity", loading && stats && "opacity-60")}>
        {error ? (
          <p class="mt-3 text-sm text-muted">{error}</p>
        ) : !stats ? (
          <p class="mt-3 text-sm text-muted">Loading…</p>
        ) : stats.kind === "server" ? (
          <ServerView stats={stats} long={long} />
        ) : (
          <PersonalView stats={stats} long={long} />
        )}
      </div>
    </section>
  );
}

function ServerView({ stats, long }: { stats: ServerStats; long: string }) {
  if (stats.plays === 0 && stats.playedSec === 0) {
    return <Empty>{stats.period === "all" ? "Nothing has played here yet." : `Nothing played in the ${long}.`}</Empty>;
  }
  return (
    <>
      <Tiles
        tiles={[
          { value: count(stats.plays), label: stats.plays === 1 ? "play" : "plays" },
          { value: formatListened(stats.playedSec), label: "of music" },
          { value: count(stats.tracks), label: stats.tracks === 1 ? "track" : "tracks" },
          { value: count(stats.people), label: stats.people === 1 ? "listener" : "listeners" },
        ]}
      />
      <Grid>
        <TopTracks tracks={stats.topTracks} />
        <TopArtists artists={stats.topArtists} />
        <Ranked
          title="Top DJs"
          rows={stats.topDjs.map((dj) => ({
            key: dj.name,
            name: dj.name,
            value: plural(dj.plays, "play"),
            sub: percent(dj.finishRate),
          }))}
        />
        <Ranked
          title="Top listeners"
          rows={stats.topListeners.map((l) => ({ key: l.name, name: l.name, value: formatListened(l.listenedSec) }))}
        />
      </Grid>
    </>
  );
}

function PersonalView({ stats, long }: { stats: PersonalStats; long: string }) {
  const empty = stats.listenedSec === 0 && stats.heard === 0 && stats.queued === 0 && stats.skips === 0;
  return (
    <>
      {empty ? (
        <Empty>{stats.period === "all" ? "Nothing recorded for you here yet." : `Nothing recorded for you in the ${long}.`}</Empty>
      ) : (
        <>
          <Tiles
            tiles={[
              { value: formatListened(stats.listenedSec), label: "listened" },
              { value: count(stats.heard), label: stats.heard === 1 ? "play heard" : "plays heard" },
              { value: count(stats.queued), label: "queued", sub: stats.queued > 0 ? percent(stats.finishRate) : undefined },
              { value: count(stats.skips), label: "skipped" },
            ]}
          />
          <Grid>
            <TopTracks tracks={stats.topTracks} />
            <TopArtists artists={stats.topArtists} />
          </Grid>
        </>
      )}
      {stats.optedOut && (
        <p class="mt-3 text-xs text-muted">
          You're left out of stats with <code class="rounded bg-raised px-1 py-0.5 text-ink">/privacy</code>, so this is
          only what was recorded before.
        </p>
      )}
    </>
  );
}

function Empty({ children }: { children: ComponentChildren }) {
  return <p class="mt-3 text-sm text-muted">{children}</p>;
}

/** The headline numbers, as a row of tiles (two per row on phones). */
function Tiles({ tiles }: { tiles: { value: string; label: string; sub?: string | undefined }[] }) {
  return (
    <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} class="min-w-0 rounded-lg bg-raised px-3 py-2">
          <div class="truncate text-lg leading-tight font-semibold tabular-nums">{t.value}</div>
          <div class="truncate text-xs text-muted">
            {t.label}
            {t.sub && <> · {t.sub}</>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Grid({ children }: { children: ComponentChildren }) {
  return <div class="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">{children}</div>;
}

function ListTitle({ children }: { children: ComponentChildren }) {
  return <h3 class="mb-1.5 text-xs font-medium text-muted">{children}</h3>;
}

function Rank({ n }: { n: number }) {
  return <span class="w-4 shrink-0 text-right text-xs text-muted tabular-nums">{n}</span>;
}

function TopTracks({ tracks }: { tracks: StatsTrack[] }) {
  if (tracks.length === 0) return null;
  return (
    <div class="min-w-0">
      <ListTitle>Top tracks</ListTitle>
      <ol class="flex flex-col gap-1.5">
        {tracks.map((t, i) => (
          <li key={t.videoId} class="flex min-w-0 items-center gap-2">
            <Rank n={i + 1} />
            <Thumbnail videoId={t.videoId} class="w-12" />
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm" title={t.title}>
                {t.title}
              </div>
              <div class="truncate text-xs text-muted">{t.author}</div>
            </div>
            <span class="shrink-0 text-xs text-muted tabular-nums">{plural(t.plays, "play")}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function TopArtists({ artists }: { artists: StatsArtist[] }) {
  return (
    <Ranked
      title="Top artists"
      rows={artists.map((a) => ({ key: a.name, name: a.name, value: plural(a.plays, "play") }))}
    />
  );
}

function Ranked({
  title,
  rows,
}: {
  title: string;
  /** `sub` is a second, quieter line under the name. */
  rows: { key: string; name: string; value: string; sub?: string | undefined }[];
}) {
  if (rows.length === 0) return null;
  return (
    <div class="min-w-0">
      <ListTitle>{title}</ListTitle>
      <ol class="flex flex-col gap-1">
        {rows.map((r, i) => (
          <li key={`${r.key}-${i}`} class="flex min-w-0 items-baseline gap-2">
            <Rank n={i + 1} />
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm" title={r.name}>
                {r.name}
              </div>
              {r.sub && <div class="truncate text-xs text-muted">{r.sub}</div>}
            </div>
            <span class="shrink-0 text-xs text-muted tabular-nums">{r.value}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A small segmented control. */
function Pills<T extends string>({
  label,
  value,
  options,
  onChange,
  class: className,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; long?: string }[];
  onChange: (value: T) => void;
  class?: string;
}) {
  return (
    <div role="group" aria-label={label} class={cn("flex rounded-full bg-raised p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          title={o.long}
          class={cn(
            "h-6 cursor-pointer rounded-full px-2.5 text-xs font-medium transition-colors",
            o.value === value ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink",
          )}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
