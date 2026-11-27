// Where a track's media comes from, and what the room knows about it beyond
// the track itself. Track ids name their source: a bare 11-character id is
// YouTube, `sc:<id>` a SoundCloud track, `vimeo:<id>` or `vimeo:<id>:<hash>`
// (unlisted) a Vimeo video. YouTube needs nothing else; for the others the
// lookups remember a thumbnail and a page link here, and a length learned while
// playing (a SoundCloud set's later tracks have none until a browser loads them).
// Kept in the database when the store has one open, else in memory (tests).
import type { DatabaseSync } from "node:sqlite";
import { logger } from "../logger.js";

export type Source = "youtube" | "soundcloud" | "vimeo";

export interface MediaInfo {
  thumbUrl?: string;
  pageUrl?: string;
  /** A length learned while playing, for a track whose lookup had none. */
  durationSec?: number;
}

/** The longest length a browser may report: anything past this is a bad report. */
export const MAX_LEARNED_SEC = 24 * 3600;

export function sourceOf(videoId: string): Source {
  if (videoId.startsWith("sc:")) return "soundcloud";
  if (videoId.startsWith("vimeo:")) return "vimeo";
  return "youtube";
}

export const SOURCE_NAMES: Record<Source, string> = { youtube: "YouTube", soundcloud: "SoundCloud", vimeo: "Vimeo" };

/** Where to open a track on its own site; `atSec` where the site takes a start time. */
export function pageUrl(videoId: string, atSec?: number): string {
  const t = Math.floor(atSec ?? 0);
  switch (sourceOf(videoId)) {
    case "youtube":
      return `https://youtu.be/${videoId}${t > 0 ? `?t=${t}` : ""}`;
    case "vimeo": {
      const [, id, hash] = videoId.split(":");
      return `https://vimeo.com/${id}${hash ? `/${hash}` : ""}${t > 0 ? `#t=${t}s` : ""}`;
    }
    case "soundcloud": {
      const known = info(videoId)?.pageUrl;
      if (known) return `${known}${t > 0 ? `#t=${t}` : ""}`;
      // A set's later tracks come with no page link; SoundCloud's own player page links to it.
      return `https://w.soundcloud.com/player/?url=${encodeURIComponent(`https://api.soundcloud.com/tracks/${videoId.slice(3)}`)}`;
    }
  }
}

/** A still for the track: YouTube's own, or the one its lookup found. */
export function thumbUrl(videoId: string): string | undefined {
  if (sourceOf(videoId) === "youtube") return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  return info(videoId)?.thumbUrl;
}

let db: DatabaseSync | undefined;
const memory = new Map<string, MediaInfo>();

export function openMedia(database: DatabaseSync): void {
  db = database;
  memory.clear();
}

export function closeMedia(): void {
  db = undefined;
  memory.clear();
}

export function info(videoId: string): MediaInfo | undefined {
  if (!db) return memory.get(videoId);
  try {
    const row = db.prepare("SELECT thumb_url, page_url, duration_sec FROM media WHERE id = ?").get(videoId) as
      | { thumb_url: string | null; page_url: string | null; duration_sec: number | null }
      | undefined;
    if (!row) return undefined;
    return {
      ...(row.thumb_url ? { thumbUrl: row.thumb_url } : {}),
      ...(row.page_url ? { pageUrl: row.page_url } : {}),
      ...(row.duration_sec ? { durationSec: row.duration_sec } : {}),
    };
  } catch (err) {
    logger.error({ err, videoId }, "media: lookup failed");
    return undefined;
  }
}

/** Remembers what a lookup found; fields left out keep what was known. */
export function remember(videoId: string, found: MediaInfo): void {
  if (!db) {
    memory.set(videoId, { ...memory.get(videoId), ...found });
    return;
  }
  try {
    db.prepare(
      `INSERT INTO media (id, thumb_url, page_url, duration_sec, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         thumb_url = COALESCE(excluded.thumb_url, thumb_url),
         page_url = COALESCE(excluded.page_url, page_url),
         duration_sec = COALESCE(excluded.duration_sec, duration_sec),
         updated_at = excluded.updated_at`,
    ).run(videoId, found.thumbUrl ?? null, found.pageUrl ?? null, found.durationSec ?? null, Date.now());
  } catch (err) {
    logger.error({ err, videoId }, "media: save failed");
  }
}

/** Test helper. */
export function resetMedia(): void {
  memory.clear();
}
