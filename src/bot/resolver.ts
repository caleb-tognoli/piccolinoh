// Turns /play input (YouTube, SoundCloud, Vimeo or Spotify link, or search
// text) into playable tracks. Searches and Spotify links end up on YouTube.
import { logger } from "../logger.js";
import { parseTime } from "./time.js";
import type { Track } from "../watchtogether/session.js";
import {
  ALBUM_TRACK_CAP,
  getAlbum,
  getTrack,
  parseSpotifyUrl,
  spotifyEnabled,
  type SpotifyTrack,
} from "./spotify.js";
import { parseSoundCloudUrl, resolveSoundCloud } from "./soundcloud.js";
import { parseVimeoUrl, resolveVimeo } from "./vimeo.js";
import { getArtistCatalog, getPlaylist, getVideo, isEmbeddable, searchSongs, searchVideos } from "./youtube.js";

const VIDEO_ID_RE = /^[\w-]{11}$/;
const SPOTIFY_TRANSLATION_CONCURRENCY = 5;
/** How many search results to try before giving up on finding an embeddable one. */
const EMBED_CANDIDATES = 3;
/** A YouTube upload within this many seconds of the Spotify track counts as the same recording. */
const DURATION_TOLERANCE_SEC = 5;

export type ResolveResult =
  | {
      ok: true;
      tracks: Track[];
      playlistName?: string;
      /** How many tracks the source had, when some didn't make it. */
      total?: number;
      /** Why they didn't: "2 not found on YouTube". */
      dropped?: string;
    }
  | { ok: false; message: string };

const fail = (message: string): ResolveResult => ({ ok: false, message });

export type YouTubeRef = { kind: "video"; id: string; startSec?: number } | { kind: "playlist"; id: string };

/** A link's start time: `t=90`, `t=1m30s` or `start=90`, in the query or the fragment. */
function linkStart(url: URL): number | undefined {
  const fragment = new URLSearchParams(url.hash.slice(1));
  const raw = url.searchParams.get("t") ?? url.searchParams.get("start") ?? fragment.get("t");
  const sec = raw ? parseTime(raw) : null;
  return sec ? Math.floor(sec) : undefined;
}

/**
 * Recognizes YouTube links. A watch link that also carries `&list=` is treated
 * as the single video; only a bare playlist link queues the whole playlist.
 */
export function parseYouTubeUrl(input: string): YouTubeRef | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  let videoId: string | null | undefined;
  if (host === "youtu.be") videoId = parts[0];
  else if (host === "youtube.com") videoId = url.searchParams.get("v") ?? (parts[0] === "shorts" ? parts[1] : null);
  else return null;

  if (videoId && VIDEO_ID_RE.test(videoId)) {
    const startSec = linkStart(url);
    return { kind: "video", id: videoId, ...(startSec ? { startSec } : {}) };
  }
  const listId = url.searchParams.get("list");
  return listId ? { kind: "playlist", id: listId } : null;
}

const isClose = (t: Track, targetSec: number) => Math.abs(t.durationSec - targetSec) <= DURATION_TOLERANCE_SEC;

/** Candidates whose length matches the target first, otherwise keeping YouTube's order. */
export function rankByDuration(candidates: Track[], targetSec: number): Track[] {
  return [...candidates.filter((t) => isClose(t, targetSec)), ...candidates.filter((t) => !isClose(t, targetSec))];
}

/** First candidate YouTube doesn't flag as unembeddable (only those can play on the site). */
async function firstEmbeddable(candidates: Track[]): Promise<Track | undefined> {
  for (const candidate of candidates.slice(0, EMBED_CANDIDATES)) {
    if (await isEmbeddable(candidate.videoId)) return candidate;
  }
  return undefined;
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

/** Starts a single resolved video at `startSec`, unless that's past its end. */
function startAt(result: ResolveResult, startSec: number | undefined): ResolveResult {
  const [track] = result.ok ? result.tracks : [];
  if (!result.ok || !track || !startSec || startSec >= track.durationSec) return result;
  return { ...result, tracks: [{ ...track, startSec }] };
}

async function resolveVideo(videoId: string): Promise<ResolveResult> {
  try {
    const { track, embeddable } = await getVideo(videoId);
    if (embeddable === false) return fail("That video's owner doesn't allow playing it on other sites.");
    if (track) return { ok: true, tracks: [track] };
  } catch (err) {
    logger.warn({ err, videoId }, "video lookup failed — trying search");
  }
  // The player endpoint can refuse metadata (bot checks); search usually still finds the video.
  const hit = (await searchVideos(videoId, 10)).find((t) => t.videoId === videoId);
  return hit ? { ok: true, tracks: [hit] } : fail("Couldn't find that video (live streams aren't supported).");
}

async function resolveSearch(query: string): Promise<ResolveResult> {
  const results = await searchVideos(query);
  if (results.length === 0) return fail("No results.");
  const hit = await firstEmbeddable(results);
  return hit ? { ok: true, tracks: [hit] } : fail("The top results can't be played on other sites.");
}

/**
 * Finds the YouTube upload of a Spotify track: YouTube Music songs first, regular
 * videos if no song has the right length. Keeps Spotify's title/artist for display.
 */
async function translateSpotifyTrack(t: SpotifyTrack): Promise<Track | null> {
  const query = [t.artist, t.title].filter(Boolean).join(" ");
  const songs = await searchSongs(query).catch((err: unknown) => {
    logger.warn({ err, query }, "YouTube Music search failed — falling back to videos");
    return [];
  });
  let candidates = rankByDuration(songs, t.durationSec);
  if (!candidates[0] || !isClose(candidates[0], t.durationSec)) {
    candidates = rankByDuration([...candidates, ...(await searchVideos(query))], t.durationSec);
  }
  const hit = await firstEmbeddable(candidates);
  return hit ? { ...hit, title: t.title, author: t.artist ?? hit.author } : null;
}

async function resolveSpotify(input: string): Promise<ResolveResult> {
  if (!spotifyEnabled()) return fail("Spotify links aren't enabled on this bot.");
  const ref = parseSpotifyUrl(input);
  if (!ref) return fail("Unrecognized Spotify link.");
  if (ref.kind === "playlist") {
    // Client Credentials apps can't read playlist contents (needs user OAuth).
    return fail("Spotify playlists aren't supported — paste an album or track link instead.");
  }

  const source =
    ref.kind === "track"
      ? await getTrack(ref.id).then((t) => (t ? { name: undefined, tracks: [t], total: 1 } : null))
      : await getAlbum(ref.id);
  if (!source) return fail("No results.");

  const translated = await mapConcurrent(source.tracks, SPOTIFY_TRANSLATION_CONCURRENCY, (t) =>
    translateSpotifyTrack(t).catch((err: unknown) => {
      logger.warn({ err, title: t.title }, "couldn't match Spotify track");
      return null;
    }),
  );
  const tracks = translated.filter((t): t is Track => t !== null);
  if (tracks.length === 0) return fail("No results.");
  const notFound = source.tracks.length - tracks.length;
  const reasons = [
    notFound > 0 ? `${notFound} not found on YouTube` : "",
    source.total > source.tracks.length ? `albums stop at ${ALBUM_TRACK_CAP}` : "",
  ].filter(Boolean);
  return {
    ok: true,
    tracks,
    ...(source.name ? { playlistName: source.name } : {}),
    ...(reasons.length > 0 ? { total: source.total, dropped: reasons.join(", ") } : {}),
  };
}

/** Same song across uploads/versions: "Opalite" and "OPALITE" match, "Opalite (Live)" doesn't. */
const songKey = (t: Track) => t.title.toLowerCase().replace(/[^\p{L}\p{N}()]+/gu, "");

/**
 * A "This Is"-style list: the newest releases' tracks first, then the artist's top
 * songs, each song once, up to `limit`.
 */
export function artistMix(latest: Track[], topSongs: Track[], limit: number): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of [...latest, ...topSongs]) {
    const key = songKey(t);
    if (seen.has(key) || seen.has(t.videoId)) continue;
    seen.add(key).add(t.videoId);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

/** /thisis: an artist's newest and most popular songs from YouTube Music. */
export async function resolveArtist(query: string, limit: number): Promise<ResolveResult> {
  try {
    const catalog = await getArtistCatalog(query.trim());
    if (!catalog) return fail(`No artist found for **${query}**.`);
    const tracks = artistMix(catalog.latest, catalog.topSongs, limit);
    return tracks.length > 0
      ? { ok: true, tracks, playlistName: `This Is ${catalog.name}` }
      : fail(`Couldn't find any playable songs by **${catalog.name}**.`);
  } catch (err) {
    logger.error({ err, query }, "resolveArtist failed");
    return fail(`Error: ${(err as Error).message}`);
  }
}

export const UNSUPPORTED_LINK = "Only YouTube, SoundCloud, Vimeo and Spotify links are supported.";

/** A SoundCloud or Vimeo result in /play's shape. */
function fromSource(
  result: { ok: true; tracks: Track[]; name?: string; total?: number; dropped?: string } | { ok: false; message: string },
): ResolveResult {
  if (!result.ok) return result;
  const { name, ...rest } = result;
  return { ...rest, ...(name !== undefined && result.tracks.length > 1 ? { playlistName: name } : {}) };
}

export async function resolveInput(input: string): Promise<ResolveResult> {
  const query = input.trim();
  try {
    if (query.startsWith("spotify:") || /^https?:\/\/open\.spotify\.com\//.test(query)) {
      return await resolveSpotify(query);
    }
    const youtube = parseYouTubeUrl(query);
    if (youtube?.kind === "video") return startAt(await resolveVideo(youtube.id), youtube.startSec);
    if (youtube?.kind === "playlist") {
      const { name, tracks, unavailable } = await getPlaylist(youtube.id);
      if (tracks.length === 0) return fail("That playlist has no playable videos.");
      return {
        ok: true,
        tracks,
        playlistName: name,
        ...(unavailable > 0 ? { total: tracks.length + unavailable, dropped: `${unavailable} unavailable` } : {}),
      };
    }
    const soundcloud = parseSoundCloudUrl(query);
    if (soundcloud === "unsupported") return fail("Only SoundCloud track and set links are supported.");
    if (soundcloud) return fromSource(await resolveSoundCloud(soundcloud));
    const vimeo = parseVimeoUrl(query);
    if (vimeo === "unsupported") return fail("Only Vimeo video and showcase links are supported.");
    if (vimeo) return fromSource(await resolveVimeo(vimeo));
    if (/^https?:\/\//.test(query)) return fail(UNSUPPORTED_LINK);
    return await resolveSearch(query);
  } catch (err) {
    logger.error({ err, input }, "resolveInput failed");
    return fail(`Error: ${(err as Error).message}`);
  }
}
