// SponsorBlock segments of the playing video (intros, sponsor reads, non-music
// parts...), which the site offers to skip with a button; nothing is skipped
// on its own. The lookup is the Discord bot's (sponsorblock.ts), handed in
// with setSegmentSource; see videoExtras.ts for when it runs.
import { type ExtraSource, videoExtra } from "./videoExtras.js";

export type SegmentSource = ExtraSource<"segments">;

const segments = videoExtra("segments", "segment");

export const setSegmentSource = segments.setSource;
export const ensureSegments = segments.ensure;
