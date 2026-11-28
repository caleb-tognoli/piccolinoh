// Things the site shows for the playing YouTube video that aren't part of the
// track itself: its chapters (chapters.ts) and its SponsorBlock segments
// (segments.ts). Each is looked up when a track starts, or when a browser opens
// a room whose track was restored after a restart, once per video (remembered
// for EXTRA_CACHE_SIZE videos). The lookups are the Discord bot's, handed in
// with setSource; without one, tracks simply have none.
import { logger } from "../logger.js";
import { sourceOf } from "./media.js";
import { type CurrentTrack, notifySessionChange, onTrackChange, type Session } from "./session.js";

export const EXTRA_CACHE_SIZE = 200;

type Field = "chapters" | "segments";
type Item<F extends Field> = NonNullable<CurrentTrack[F]>[number];
export type ExtraSource<F extends Field> = (videoId: string) => Promise<Item<F>[]>;

export interface VideoExtra<F extends Field> {
  setSource(source: ExtraSource<F> | undefined): void;
  /**
   * Gives the session's current track its `field`: right away when the video's
   * are known, otherwise once the lookup lands, if that track is still playing.
   */
  ensure(session: Session): void;
}

/** `field` of the playing track, looked up through a source set later. `what` names it in logs. */
export function videoExtra<F extends Field>(field: F, what: string): VideoExtra<F> {
  let source: ExtraSource<F> | undefined;
  /** videoId -> what it has, or the lookup still running. Oldest first. */
  const cache = new Map<string, Item<F>[] | Promise<Item<F>[]>>();
  /** Current tracks a lookup was started for, so each play looks once. */
  const looked = new WeakSet<CurrentTrack>();

  function lookup(from: ExtraSource<F>, videoId: string): Item<F>[] | Promise<Item<F>[]> {
    const known = cache.get(videoId);
    if (known) {
      cache.delete(videoId);
      cache.set(videoId, known);
      return known;
    }
    const running = from(videoId).then(
      (items) => {
        if (cache.get(videoId) === running) cache.set(videoId, items);
        return items;
      },
      (err: unknown) => {
        // Not cached, so the next play of it tries again.
        if (cache.get(videoId) === running) cache.delete(videoId);
        logger.debug({ err, videoId }, `${what} lookup failed`);
        return [];
      },
    );
    cache.set(videoId, running);
    if (cache.size > EXTRA_CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return running;
  }

  function give(current: CurrentTrack, items: Item<F>[]): void {
    (current as Record<Field, unknown>)[field] = items;
  }

  function ensure(session: Session): void {
    const current = session.current;
    if (!source || !current || current[field] || looked.has(current)) return;
    // Only YouTube videos have these; SoundCloud and Vimeo tracks have none.
    if (sourceOf(current.videoId) !== "youtube") return;
    looked.add(current);
    const found = lookup(source, current.videoId);
    if (Array.isArray(found)) {
      if (found.length > 0) give(current, found);
      return;
    }
    void found.then((items) => {
      if (session.current !== current || items.length === 0) return;
      give(current, items);
      notifySessionChange(session);
    });
  }

  onTrackChange((session, _ended, started) => {
    if (started) ensure(session);
  });

  return {
    setSource(s) {
      source = s;
      cache.clear();
    },
    ensure,
  };
}
