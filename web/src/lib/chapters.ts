/** Chapter starts, in order from 0 (kept free of web imports: the server tests import this file). */
type Starts = readonly { startSec: number }[];

/** Within this long of a chapter's start, "previous chapter" goes to the one before. */
export const PREVIOUS_GRACE_SEC = 3;

/** Index of the chapter playing at `sec` (chapters start at 0, in order). */
export function chapterIndexAt(chapters: Starts, sec: number): number {
  let i = 0;
  while (i + 1 < chapters.length && chapters[i + 1]!.startSec <= sec) i += 1;
  return i;
}

/**
 * Where a chapter jump from `sec` lands: the next chapter's start, or the
 * current chapter's start (the previous one's when just past it). null when
 * there's no next chapter.
 */
export function chapterJump(chapters: Starts, sec: number, dir: 1 | -1): { index: number; sec: number } | null {
  const i = chapterIndexAt(chapters, sec);
  const index = dir > 0 ? i + 1 : sec - chapters[i]!.startSec < PREVIOUS_GRACE_SEC ? Math.max(0, i - 1) : i;
  const chapter = chapters[index];
  return chapter ? { index, sec: chapter.startSec } : null;
}
