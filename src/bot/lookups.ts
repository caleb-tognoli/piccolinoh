// The bot's YouTube, SoundCloud, Vimeo and Spotify lookups, handed to the site's Add boxes
// (src/watchtogether/lookups.ts). Same rules as /play.
import type { LookupService } from "../watchtogether/lookups.js";
import { sourceOf } from "../watchtogether/media.js";
import { parseYouTubeUrl, resolveInput, UNSUPPORTED_LINK } from "./resolver.js";
import { parseSoundCloudUrl } from "./soundcloud.js";
import { parseVimeoUrl, vimeoEnabledShowcases } from "./vimeo.js";
import { parseSpotifyUrl, spotifyEnabled } from "./spotify.js";
import { isEmbeddable, searchVideos } from "./youtube.js";

const SPOTIFY_LABELS = { album: "Spotify album", track: "Spotify track", playlist: "Spotify playlist" } as const;

export const botLookups: LookupService = {
  classify(input) {
    const query = input.trim();
    if (query.startsWith("spotify:") || /^https?:\/\/open\.spotify\.com\//.test(query)) {
      if (!spotifyEnabled()) return { kind: "unsupported", message: "Spotify links aren't enabled on this bot." };
      const ref = parseSpotifyUrl(query);
      if (!ref) return { kind: "unsupported", message: "Unrecognized Spotify link." };
      if (ref.kind === "playlist") {
        return { kind: "unsupported", message: "Spotify playlists aren't supported — paste an album or track link instead." };
      }
      return { kind: "collection", label: SPOTIFY_LABELS[ref.kind] };
    }
    const youtube = parseYouTubeUrl(query);
    if (youtube?.kind === "video") return { kind: "video" };
    if (youtube?.kind === "playlist") return { kind: "collection", label: "YouTube playlist" };
    const soundcloud = parseSoundCloudUrl(query);
    if (soundcloud === "unsupported") return { kind: "unsupported", message: "Only SoundCloud track and set links are supported." };
    // A short link may be a set; it then shows as several results.
    if (soundcloud) return soundcloud.kind === "set" ? { kind: "collection", label: "SoundCloud set" } : { kind: "video" };
    const vimeo = parseVimeoUrl(query);
    if (vimeo === "unsupported") return { kind: "unsupported", message: "Only Vimeo video and showcase links are supported." };
    if (vimeo?.kind === "showcase") {
      return vimeoEnabledShowcases()
        ? { kind: "collection", label: "Vimeo showcase" }
        : { kind: "unsupported", message: "Vimeo showcases aren't enabled on this bot — paste a single video instead." };
    }
    if (vimeo) return { kind: "video" };
    if (/^https?:\/\//.test(query)) return { kind: "unsupported", message: UNSUPPORTED_LINK };
    return { kind: "search" };
  },
  search: (query, limit) => searchVideos(query, limit),
  async resolve(input) {
    const result = await resolveInput(input);
    if (!result.ok) return { ok: false, message: result.message };
    return {
      ok: true,
      tracks: result.tracks,
      ...(result.playlistName ? { playlistName: result.playlistName } : {}),
      ...(result.dropped ? { dropped: result.dropped } : {}),
    };
  },
  // SoundCloud and Vimeo tracks are checked when looked up.
  embeddable: (videoId) => (sourceOf(videoId) === "youtube" ? isEmbeddable(videoId) : Promise.resolve(true)),
};
