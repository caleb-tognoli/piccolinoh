/** SponsorBlock segments on the site (kept free of web imports: the server tests import this file). */
type Kind = "nonMusic" | "intro" | "outro" | "sponsor" | "promo";
type Span = { kind: Kind; startSec: number; endSec: number };

/** The skip button's label for each kind. */
export const SKIP_LABELS: Record<Kind, string> = {
  nonMusic: "Skip non-music",
  intro: "Skip intro",
  outro: "Skip outro",
  sponsor: "Skip sponsor",
  promo: "Skip self-promo",
};

/** What the progress bar's tooltip calls each kind. */
export const SEGMENT_TITLES: Record<Kind, string> = {
  nonMusic: "Non-music",
  intro: "Intro",
  outro: "Outro",
  sponsor: "Sponsor",
  promo: "Self-promo",
};

/**
 * Near a segment's end the button isn't worth showing: by the time a click
 * reaches the server, the room is past it.
 */
export const SKIP_TAIL_SEC = 1;

/** The segment playing at `sec`, when there's one. */
export function segmentAt<S extends Span>(segments: readonly S[] | undefined, sec: number): S | undefined {
  return segments?.find((s) => s.startSec <= sec && sec < s.endSec);
}

/** The segment the skip button offers at `sec`: one playing, and not about to end anyway. */
export function skippableAt<S extends Span>(segments: readonly S[] | undefined, sec: number): S | undefined {
  const s = segmentAt(segments, sec);
  return s && s.endSec - sec > SKIP_TAIL_SEC ? s : undefined;
}
