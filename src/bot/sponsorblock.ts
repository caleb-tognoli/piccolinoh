// SponsorBlock (sponsor.ajay.app): community-submitted stretches of YouTube
// videos worth skipping. Asked by hash prefix, so the service never learns
// which video is playing; the reply holds every video sharing that prefix.
import { createHash } from "node:crypto";
import type { Segment, SegmentKind } from "../watchtogether/session.js";

const API_BASE = "https://sponsor.ajay.app/api/skipSegments";
const TIMEOUT_MS = 5000;
/** Shorter segments aren't worth a button. */
export const MIN_SEGMENT_SEC = 2;

/** SponsorBlock's categories the site offers to skip, and what it calls them. */
const KINDS: Record<string, SegmentKind> = {
  music_offtopic: "nonMusic",
  intro: "intro",
  outro: "outro",
  sponsor: "sponsor",
  selfpromo: "promo",
  interaction: "promo",
};

/** A segment as SponsorBlock sends it. */
export interface RawSegment {
  category: string;
  actionType?: string;
  segment: [number, number];
}

interface VideoSegments {
  videoID: string;
  segments: RawSegment[];
}

/**
 * The segments the site offers to skip, in order: only skippable kinds we
 * show, at least MIN_SEGMENT_SEC long, overlapping ones merged (keeping the
 * longer one's kind).
 */
export function cleanSegments(raw: RawSegment[]): Segment[] {
  const found = raw
    .filter((s) => (s.actionType ?? "skip") === "skip" && KINDS[s.category] !== undefined)
    .map((s) => ({ kind: KINDS[s.category]!, startSec: Math.max(0, s.segment[0]), endSec: s.segment[1] }))
    .filter((s) => s.endSec - s.startSec >= MIN_SEGMENT_SEC)
    .sort((a, b) => a.startSec - b.startSec);
  const merged: Segment[] = [];
  for (const s of found) {
    const last = merged.at(-1);
    if (!last || s.startSec >= last.endSec) {
      merged.push(s);
      continue;
    }
    if (s.endSec - s.startSec > last.endSec - last.startSec) last.kind = s.kind;
    last.endSec = Math.max(last.endSec, s.endSec);
  }
  return merged;
}

/** A YouTube video's segments the site offers to skip; [] when it has none. */
export async function getSegments(videoId: string, fetchImpl: typeof fetch = fetch): Promise<Segment[]> {
  const prefix = createHash("sha256").update(videoId).digest("hex").slice(0, 4);
  const params = new URLSearchParams({
    categories: JSON.stringify(Object.keys(KINDS)),
    actionTypes: JSON.stringify(["skip"]),
  });
  const res = await fetchImpl(`${API_BASE}/${prefix}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  // 404: no video with this prefix has any.
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`SponsorBlock answered ${res.status}`);
  const videos = (await res.json()) as VideoSegments[];
  return cleanSegments(videos.find((v) => v.videoID === videoId)?.segments ?? []);
}
