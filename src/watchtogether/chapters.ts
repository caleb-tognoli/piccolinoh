// Chapters of the playing video, for the site's progress bar. The lookup itself
// is the Discord bot's (YouTube), handed in with setChapterSource; see
// videoExtras.ts for when it runs and what's remembered.
import { EXTRA_CACHE_SIZE, type ExtraSource, videoExtra } from "./videoExtras.js";

export const CHAPTER_CACHE_SIZE = EXTRA_CACHE_SIZE;

export type ChapterSource = ExtraSource<"chapters">;

const chapters = videoExtra("chapters", "chapter");

export const setChapterSource = chapters.setSource;
export const ensureChapters = chapters.ensure;
