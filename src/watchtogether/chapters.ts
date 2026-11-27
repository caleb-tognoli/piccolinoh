// Chapters of the playing video, for the site's progress bar. They're looked up
// when a track starts, or when a browser opens a room whose track was restored
// after a restart, once per video (remembered for CHAPTER_CACHE_SIZE videos).
// The lookup itself is the Discord bot's (YouTube), handed in with
// setChapterSource; without one, tracks simply have no chapters.
import { logger } from "../logger.js";
import { sourceOf } from "./media.js";
import { type Chapter, type CurrentTrack, notifySessionChange, onTrackChange, type Session } from "./session.js";

export const CHAPTER_CACHE_SIZE = 200;

export type ChapterSource = (videoId: string) => Promise<Chapter[]>;

let source: ChapterSource | undefined;
/** videoId -> its chapters, or the lookup still running. Oldest first. */
const cache = new Map<string, Chapter[] | Promise<Chapter[]>>();
/** Current tracks a lookup was started for, so each play looks once. */
const looked = new WeakSet<CurrentTrack>();

export function setChapterSource(s: ChapterSource | undefined): void {
  source = s;
  cache.clear();
}

/**
 * Gives the session's current track its chapters: right away when the video's
 * are known, otherwise once the lookup lands, if that track is still playing.
 */
export function ensureChapters(session: Session): void {
  const current = session.current;
  if (!source || !current || current.chapters || looked.has(current)) return;
  // Chapters are YouTube's; SoundCloud and Vimeo tracks have none.
  if (sourceOf(current.videoId) !== "youtube") return;
  looked.add(current);
  const found = lookup(source, current.videoId);
  if (Array.isArray(found)) {
    if (found.length > 0) current.chapters = found;
    return;
  }
  void found.then((chapters) => {
    if (session.current !== current || chapters.length === 0) return;
    current.chapters = chapters;
    notifySessionChange(session);
  });
}

function lookup(source: ChapterSource, videoId: string): Chapter[] | Promise<Chapter[]> {
  const known = cache.get(videoId);
  if (known) {
    cache.delete(videoId);
    cache.set(videoId, known);
    return known;
  }
  const running = source(videoId).then(
    (chapters) => {
      if (cache.get(videoId) === running) cache.set(videoId, chapters);
      return chapters;
    },
    (err: unknown) => {
      // Not cached, so the next play of it tries again.
      if (cache.get(videoId) === running) cache.delete(videoId);
      logger.debug({ err, videoId }, "chapter lookup failed");
      return [];
    },
  );
  cache.set(videoId, running);
  if (cache.size > CHAPTER_CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return running;
}

onTrackChange((session, _ended, started) => {
  if (started) ensureChapters(session);
});
