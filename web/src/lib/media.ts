// Where a track's media comes from. Mirrors src/watchtogether/media.ts: a bare
// id is YouTube, `sc:<id>` SoundCloud, `vimeo:<id>[:<hash>]` Vimeo. The server
// keeps SoundCloud and Vimeo stills and page links (/media/<id>/thumb|open).

export type Source = "youtube" | "soundcloud" | "vimeo";

export function sourceOf(videoId: string): Source {
  if (videoId.startsWith("sc:")) return "soundcloud";
  if (videoId.startsWith("vimeo:")) return "vimeo";
  return "youtube";
}

export const SOURCE_NAMES: Record<Source, string> = { youtube: "YouTube", soundcloud: "SoundCloud", vimeo: "Vimeo" };

/** A still for the track. */
export function thumbUrl(videoId: string): string {
  return sourceOf(videoId) === "youtube"
    ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`
    : `/media/${encodeURIComponent(videoId)}/thumb`;
}

/** The track on its own site, from `atSec` when that's a second or more in and the site takes it. */
export function pageUrl(videoId: string, atSec?: number): string {
  const t = Math.floor(atSec ?? 0);
  switch (sourceOf(videoId)) {
    case "youtube":
      return `https://youtu.be/${videoId}${t > 0 ? `?t=${t}` : ""}`;
    case "vimeo": {
      const [, id, hash] = videoId.split(":");
      return `https://vimeo.com/${id}${hash ? `/${hash}` : ""}${t > 0 ? `#t=${t}s` : ""}`;
    }
    case "soundcloud":
      // Only the server knows a SoundCloud track's page; it redirects there.
      return new URL(`/media/${encodeURIComponent(videoId)}/open`, window.location.origin).href;
  }
}
