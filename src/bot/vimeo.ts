// Vimeo videos and showcases. A video needs no key: Vimeo's public oEmbed gives
// its title, uploader, length and still. A showcase's videos can only be listed
// through Vimeo's API, so showcases need VIMEO_TOKEN (a personal access token
// with the public scope); the showcase page names its owner, whom the API needs.
import { config } from "../config.js";
import { logger } from "../logger.js";
import { remember } from "../watchtogether/media.js";
import type { Track } from "../watchtogether/session.js";

const OEMBED_URL = "https://vimeo.com/api/oembed.json";
const API_BASE = "https://api.vimeo.com";
const FETCH_TIMEOUT_MS = 10_000;
/** Showcases stop here (each page of the API is 100 videos). */
export const SHOWCASE_TRACK_CAP = 500;
const PAGE_SIZE = 100;
const USER_AGENT = "Mozilla/5.0 (compatible; piccolinoh)";

export type VimeoRef = { kind: "video"; id: string; hash?: string; startSec?: number } | { kind: "showcase"; id: string };

export function vimeoEnabledShowcases(): boolean {
  return !!config.VIMEO_TOKEN;
}

/** `#t=90s`, `#t=1m30s` or `#t=90` on a Vimeo link. */
function linkStart(url: URL): number | undefined {
  const raw = new URLSearchParams(url.hash.slice(1)).get("t");
  if (!raw) return undefined;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(raw);
  if (!m) return undefined;
  const sec = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return sec > 0 ? sec : undefined;
}

/**
 * Recognizes Vimeo links: `vimeo.com/<id>`, `vimeo.com/<id>/<hash>` (unlisted),
 * `player.vimeo.com/video/<id>?h=<hash>`, a video inside a channel, group or
 * showcase, and `vimeo.com/showcase/<id>` (or the older `/album/<id>`).
 * Other Vimeo pages are `unsupported`; non-Vimeo input is null.
 */
export function parseVimeoUrl(input: string): VimeoRef | "unsupported" | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  const startSec = linkStart(url);
  const video = (id: string, hash?: string | null): VimeoRef => ({
    kind: "video",
    id,
    ...(hash && /^[0-9a-f]+$/i.test(hash) ? { hash } : {}),
    ...(startSec ? { startSec } : {}),
  });
  const isId = (s: string | undefined): s is string => !!s && /^\d+$/.test(s);
  if (host === "player.vimeo.com") {
    return parts[0] === "video" && isId(parts[1]) ? video(parts[1], url.searchParams.get("h")) : "unsupported";
  }
  if (host !== "vimeo.com") return null;
  if (isId(parts[0])) return video(parts[0], parts[1]);
  if ((parts[0] === "showcase" || parts[0] === "album") && isId(parts[1])) {
    // A video opened inside a showcase: /showcase/<id>/video/<video id>.
    if (parts[2] === "video" && isId(parts[3])) return video(parts[3]);
    return parts.length === 2 ? { kind: "showcase", id: parts[1] } : "unsupported";
  }
  // /channels/<name>/<id>, /groups/<name>/videos/<id>
  const last = parts[parts.length - 1];
  if ((parts[0] === "channels" || parts[0] === "groups") && isId(last)) return video(last);
  return "unsupported";
}

export type VimeoResult =
  | { ok: true; tracks: Track[]; name?: string; total?: number; dropped?: string }
  | { ok: false; message: string };

const fail = (message: string): VimeoResult => ({ ok: false, message });

export function vimeoId(id: string, hash?: string): string {
  return `vimeo:${id}${hash ? `:${hash}` : ""}`;
}

interface OEmbed {
  title?: string;
  author_name?: string;
  duration?: number;
  thumbnail_url?: string;
  video_id?: number;
}

async function resolveVideo(ref: Extract<VimeoRef, { kind: "video" }>): Promise<VimeoResult> {
  const page = `https://vimeo.com/${ref.id}${ref.hash ? `/${ref.hash}` : ""}`;
  const res = await fetch(`${OEMBED_URL}?width=640&url=${encodeURIComponent(page)}`, {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  // 403: embedding turned off (or limited to some sites); 404: private, deleted, or a wrong hash.
  if (res.status === 403) return fail("That Vimeo video's owner doesn't allow playing it on other sites.");
  if (res.status === 404) return fail("Couldn't find that Vimeo video (private ones can't be played).");
  if (!res.ok) return fail(`Vimeo answered ${res.status}; try again later.`);
  const data = (await res.json()) as OEmbed;
  if (!data.duration) return fail("That Vimeo video has no length (live streams aren't supported).");
  const videoId = vimeoId(ref.id, ref.hash);
  remember(videoId, { ...(data.thumbnail_url ? { thumbUrl: data.thumbnail_url } : {}), pageUrl: page });
  const track: Track = { videoId, title: data.title ?? "Untitled", author: data.author_name ?? "Vimeo", durationSec: data.duration };
  if (ref.startSec && ref.startSec < data.duration) track.startSec = ref.startSec;
  return { ok: true, tracks: [track] };
}

interface ApiVideo {
  name?: string;
  duration?: number;
  link?: string;
  uri?: string;
  pictures?: { base_link?: string } | null;
  privacy?: { embed?: string };
  user?: { name?: string };
}

/** A showcase's owner, as the showcase page names it (the API asks for one). */
async function showcaseOwner(id: string): Promise<string | undefined> {
  const res = await fetch(`https://vimeo.com/showcase/${id}`, {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return undefined;
  const html = await res.text();
  return /"albumData":\{.*?"user":\{"uri":"\/users\/(\d+)"/s.exec(html)?.[1];
}

async function api<T>(path: string): Promise<{ status: number; body?: T }> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      authorization: `bearer ${config.VIMEO_TOKEN}`,
      accept: "application/vnd.vimeo.*+json;version=3.4",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  return { status: res.status, ...(res.ok ? { body: (await res.json()) as T } : {}) };
}

/** A showcase video as a queue track: the unlisted hash comes from its link. */
export function apiVideoToTrack(v: ApiVideo): Track | null {
  const id = /\/videos\/(\d+)/.exec(v.uri ?? "")?.[1];
  if (!id || !v.duration) return null;
  const hash = v.link ? /vimeo\.com\/\d+\/([0-9a-f]+)/i.exec(v.link)?.[1] : undefined;
  const videoId = vimeoId(id, hash);
  remember(videoId, {
    ...(v.pictures?.base_link ? { thumbUrl: `${v.pictures.base_link}_640x360` } : {}),
    ...(v.link ? { pageUrl: v.link } : {}),
  });
  return { videoId, title: v.name ?? "Untitled", author: v.user?.name ?? "Vimeo", durationSec: v.duration };
}

async function resolveShowcase(id: string): Promise<VimeoResult> {
  if (!vimeoEnabledShowcases()) return fail("Vimeo showcases aren't enabled on this bot — paste a single video instead.");
  const owner = await showcaseOwner(id);
  if (!owner) return fail("Couldn't find that Vimeo showcase.");
  const meta = await api<{ name?: string; metadata?: { connections?: { videos?: { total?: number } } } }>(
    `/users/${owner}/albums/${id}?fields=name,metadata.connections.videos.total`,
  );
  if (meta.status === 401 || meta.status === 403) return fail("That Vimeo showcase is private or password-protected.");
  if (!meta.body) return fail(`Vimeo answered ${meta.status}; try again later.`);
  const fields = "uri,name,duration,link,pictures.base_link,privacy.embed,user.name";
  const videos: ApiVideo[] = [];
  for (let page = 1; videos.length < SHOWCASE_TRACK_CAP; page++) {
    const res = await api<{ data: ApiVideo[]; paging?: { next?: string | null } }>(
      `/users/${owner}/albums/${id}/videos?per_page=${PAGE_SIZE}&page=${page}&fields=${fields}`,
    );
    if (!res.body) {
      if (page === 1) return fail(`Vimeo answered ${res.status}; try again later.`);
      break;
    }
    videos.push(...res.body.data);
    if (!res.body.paging?.next) break;
  }
  let blocked = 0;
  const tracks: Track[] = [];
  for (const v of videos.slice(0, SHOWCASE_TRACK_CAP)) {
    const track = v.privacy?.embed === "public" || !v.privacy?.embed ? apiVideoToTrack(v) : null;
    if (track) tracks.push(track);
    else blocked++;
  }
  if (tracks.length === 0) return fail("None of that showcase's videos can be played on other sites.");
  const total = meta.body.metadata?.connections?.videos?.total ?? videos.length;
  const reasons = [
    blocked > 0 ? `${blocked} can't play on other sites` : "",
    total > videos.length ? `showcases stop at ${SHOWCASE_TRACK_CAP}` : "",
  ].filter(Boolean);
  return {
    ok: true,
    tracks,
    ...(meta.body.name ? { name: meta.body.name } : {}),
    ...(reasons.length > 0 ? { total, dropped: reasons.join(", ") } : {}),
  };
}

export async function resolveVimeo(ref: VimeoRef): Promise<VimeoResult> {
  try {
    return ref.kind === "video" ? await resolveVideo(ref) : await resolveShowcase(ref.id);
  } catch (err) {
    logger.warn({ err, ref }, "Vimeo lookup failed");
    return fail("Couldn't reach Vimeo; try again later.");
  }
}
