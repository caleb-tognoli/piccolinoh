// SoundCloud tracks and sets, from their public pages (no API key: SoundCloud's
// API is closed to new apps). A track or set page carries its data as JSON for
// the page's own scripts. A set lists every track's id, but only its first few
// in full; the rest are filled in from the public oEmbed endpoint, which gives
// a title and artwork but no length, so those are queued with length 0 and the
// first browser that plays one reports it (control.ts learnLength).
import { logger } from "../logger.js";
import { remember } from "../watchtogether/media.js";
import type { Track } from "../watchtogether/session.js";

const OEMBED_URL = "https://soundcloud.com/oembed";
const FETCH_TIMEOUT_MS = 10_000;
/** Each later track costs an oEmbed lookup, so huge sets stop here. */
export const SET_TRACK_CAP = 200;
const OEMBED_CONCURRENCY = 5;
const USER_AGENT = "Mozilla/5.0 (compatible; piccolinoh)";

export type SoundCloudRef = { kind: "track" | "set"; url: string } | { kind: "trackId"; id: string };

/** Paths on soundcloud.com that are never a user's track or set. */
const RESERVED = new Set(["discover", "stream", "search", "you", "upload", "charts", "pages", "settings", "messages", "notifications", "people", "tags", "terms-of-use", "mobile", "jobs", "imprint", "popular", "feed"]);

/**
 * Recognizes SoundCloud links: `soundcloud.com/<user>/<track>`,
 * `soundcloud.com/<user>/sets/<set>`, `on.soundcloud.com/<code>` (a short link
 * to either) and `api.soundcloud.com/tracks/<id>`. Anything else on SoundCloud
 * (profiles, likes) is `unsupported`; non-SoundCloud input is null.
 */
export function parseSoundCloudUrl(input: string): SoundCloudRef | "unsupported" | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  if (host === "on.soundcloud.com") return parts.length === 1 ? { kind: "track", url: `https://on.soundcloud.com/${parts[0]}` } : "unsupported";
  if (host === "api.soundcloud.com") {
    return parts[0] === "tracks" && /^\d+$/.test(parts[1] ?? "") ? { kind: "trackId", id: parts[1]! } : "unsupported";
  }
  if (host !== "soundcloud.com") return null;
  const [user, second, third] = parts;
  if (!user || RESERVED.has(user)) return "unsupported";
  if (second === "sets" && third && parts.length === 3) return { kind: "set", url: `https://soundcloud.com/${user}/sets/${third}` };
  // A private link ends in its secret token (/s-xxxx); those can't be embedded for everyone.
  if (second && parts.length === 2 && !["sets", "likes", "tracks", "albums", "reposts", "popular-tracks", "followers", "following", "comments"].includes(second)) {
    return { kind: "track", url: `https://soundcloud.com/${user}/${second}` };
  }
  return "unsupported";
}

/** What the page JSON says about a track (in full, or just id and policy for a set's later tracks). */
interface SoundApi {
  id: number;
  kind: string;
  title?: string;
  duration?: number;
  full_duration?: number;
  policy?: string;
  embeddable_by?: string;
  permalink_url?: string;
  artwork_url?: string | null;
  sharing?: string;
  user?: { username?: string; avatar_url?: string };
  publisher_metadata?: { artist?: string } | null;
}

interface SetApi {
  kind: "playlist";
  title: string;
  track_count: number;
  tracks: SoundApi[];
  artwork_url?: string | null;
  permalink_url?: string;
}

export type SoundCloudResult =
  | { ok: true; tracks: Track[]; name?: string; total?: number; dropped?: string }
  | { ok: false; message: string };

const fail = (message: string): SoundCloudResult => ({ ok: false, message });

async function fetchText(url: string): Promise<{ status: number; text: string; finalUrl: string }> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  return { status: res.status, text: await res.text(), finalUrl: res.url };
}

/** The page's own data: `window.__sc_hydration = [...]`, one entry per thing it shows. */
export function hydration(html: string): { hydratable: string; data: unknown }[] | undefined {
  const match = /window\.__sc_hydration\s*=\s*(\[.*?\]);\s*<\/script>/s.exec(html);
  if (!match) return undefined;
  try {
    return JSON.parse(match[1]!) as { hydratable: string; data: unknown }[];
  } catch {
    return undefined;
  }
}

/** A bigger still than the page's 100px "large" artwork. */
function artwork(url: string | null | undefined): string | undefined {
  return url ? url.replace(/-large\.(jpg|png)$/, "-t500x500.$1") : undefined;
}

/** Why a track can't play on the site, or undefined when it can. */
export function unplayable(sound: SoundApi): string | undefined {
  // SNIP: SoundCloud Go+ tracks only play a 30-second preview outside SoundCloud.
  if (sound.policy === "SNIP") return "a preview only (SoundCloud Go+)";
  if (sound.policy === "BLOCK") return "not available in this region";
  if (sound.embeddable_by && sound.embeddable_by !== "all") return "not embeddable";
  return undefined;
}

/** A fully described track (from a page) as a queue track; remembers its still and page. */
export function soundToTrack(sound: SoundApi): Track {
  const videoId = `sc:${sound.id}`;
  remember(videoId, {
    ...(artwork(sound.artwork_url ?? sound.user?.avatar_url) ? { thumbUrl: artwork(sound.artwork_url ?? sound.user?.avatar_url)! } : {}),
    ...(sound.permalink_url ? { pageUrl: sound.permalink_url } : {}),
  });
  return {
    videoId,
    title: sound.title ?? "Untitled",
    author: sound.publisher_metadata?.artist || sound.user?.username || "SoundCloud",
    durationSec: Math.round((sound.full_duration ?? sound.duration ?? 0) / 10) / 100,
  };
}

interface OEmbed {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
}

/** A track known only by id, from oEmbed: no length (learned when it plays). */
async function trackById(id: string | number): Promise<Track | null> {
  const target = `https://api.soundcloud.com/tracks/${id}`;
  const res = await fetch(`${OEMBED_URL}?format=json&url=${encodeURIComponent(target)}`, {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as OEmbed;
  const author = data.author_name ?? "SoundCloud";
  // oEmbed titles read "<title> by <author>".
  const suffix = ` by ${author}`;
  const title = data.title?.endsWith(suffix) ? data.title.slice(0, -suffix.length) : (data.title ?? "Untitled");
  const videoId = `sc:${id}`;
  if (data.thumbnail_url) remember(videoId, { thumbUrl: data.thumbnail_url });
  return { videoId, title, author, durationSec: 0 };
}

async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** A set's tracks in order: full ones as they are, later ones from oEmbed; unplayable ones dropped. */
async function setTracks(set: SetApi): Promise<SoundCloudResult> {
  const listed = set.tracks.slice(0, SET_TRACK_CAP);
  let blocked = 0;
  let missing = 0;
  const tracks = await mapConcurrent(listed, OEMBED_CONCURRENCY, async (sound) => {
    if (unplayable(sound)) {
      blocked++;
      return null;
    }
    if (sound.title) return soundToTrack(sound);
    const track = await trackById(sound.id).catch((err: unknown) => {
      logger.warn({ err, id: sound.id }, "SoundCloud oEmbed failed");
      return null;
    });
    if (!track) missing++;
    return track;
  });
  const playable = tracks.filter((t): t is Track => t !== null);
  if (playable.length === 0) return fail(blocked > 0 ? "None of that set's tracks can be played on other sites." : "That set has no tracks.");
  const total = Math.max(set.track_count, set.tracks.length);
  const reasons = [
    blocked > 0 ? `${plural(blocked, "track")} can't play outside SoundCloud` : "",
    missing > 0 ? `${missing} not found` : "",
    total > listed.length ? `sets stop at ${SET_TRACK_CAP}` : "",
  ].filter(Boolean);
  return {
    ok: true,
    tracks: playable,
    name: set.title,
    ...(reasons.length > 0 ? { total, dropped: reasons.join(", ") } : {}),
  };
}

/** Resolves a SoundCloud link to tracks, like /play does for YouTube. */
export async function resolveSoundCloud(ref: SoundCloudRef): Promise<SoundCloudResult> {
  if (ref.kind === "trackId") {
    const track = await trackById(ref.id);
    return track ? { ok: true, tracks: [track] } : fail("Couldn't find that SoundCloud track.");
  }
  const page = await fetchText(ref.url);
  if (page.status === 404) return fail("That SoundCloud page doesn't exist (private tracks can't be played).");
  if (page.status >= 400) return fail(`SoundCloud answered ${page.status}; try again later.`);
  const entries = hydration(page.text);
  const sound = entries?.find((e) => e.hydratable === "sound")?.data as SoundApi | undefined;
  const set = entries?.find((e) => e.hydratable === "playlist")?.data as SetApi | undefined;
  if (set?.kind === "playlist") return setTracks(set);
  if (sound?.kind === "track") {
    if (sound.sharing && sound.sharing !== "public") return fail("Private SoundCloud tracks can't be played on the site.");
    const why = unplayable(sound);
    if (why) return fail(`That SoundCloud track can't play outside SoundCloud: ${why}.`);
    return { ok: true, tracks: [soundToTrack(sound)] };
  }
  logger.warn({ url: page.finalUrl }, "SoundCloud page had no track or set data");
  return fail("Only SoundCloud track and set links are supported.");
}
