import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Showcases need a Vimeo token; set before config.ts reads the environment.
vi.hoisted(() => {
  process.env["VIMEO_TOKEN"] = "test-vimeo-token";
});

import { resolveInput } from "../src/bot/resolver.js";
import { botLookups } from "../src/bot/lookups.js";
import { parseSoundCloudUrl, resolveSoundCloud } from "../src/bot/soundcloud.js";
import { parseVimeoUrl, resolveVimeo } from "../src/bot/vimeo.js";
import { info, pageUrl, resetMedia, sourceOf, thumbUrl } from "../src/watchtogether/media.js";

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => resetMedia());

// Shapes as SoundCloud's pages carry them (checked against real pages, 2026-11-27).
const fullSound = (id: number, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "track",
  title,
  duration: 213_886,
  full_duration: 213_890,
  policy: "MONETIZE",
  embeddable_by: "all",
  sharing: "public",
  permalink_url: `https://soundcloud.com/forss/${title.toLowerCase().replace(/ /g, "-")}`,
  artwork_url: `https://i1.sndcdn.com/artworks-${id}-large.jpg`,
  user: { username: "Forss" },
  publisher_metadata: { artist: "Forss" },
  ...extra,
});
const page = (hydratable: string, data: unknown) =>
  `<html><script>window.__sc_hydration = ${JSON.stringify([{ hydratable: "user", data: {} }, { hydratable, data }])};</script></html>`;

function stubFetch(routes: Record<string, () => Response>) {
  const fetch = vi.fn(async (url: string) => {
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    return key ? routes[key]!() : new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const html = (body: string) => () => new Response(body, { status: 200 });
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });

describe("sources", () => {
  it("tells sources apart by id", () => {
    expect(sourceOf("dQw4w9WgXcQ")).toBe("youtube");
    expect(sourceOf("sc:293")).toBe("soundcloud");
    expect(sourceOf("vimeo:76979871:abc123")).toBe("vimeo");
  });

  it("builds page links", () => {
    expect(pageUrl("dQw4w9WgXcQ", 90)).toBe("https://youtu.be/dQw4w9WgXcQ?t=90");
    expect(pageUrl("vimeo:1:ab12", 30)).toBe("https://vimeo.com/1/ab12#t=30s");
    // A set's later track has no page link: SoundCloud's own player page stands in.
    expect(pageUrl("sc:300")).toContain("w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F300");
  });
});

describe("parseSoundCloudUrl", () => {
  it("recognizes tracks, sets, short links and track ids", () => {
    expect(parseSoundCloudUrl("https://soundcloud.com/forss/flickermood?in=x")).toEqual({ kind: "track", url: "https://soundcloud.com/forss/flickermood" });
    expect(parseSoundCloudUrl("https://m.soundcloud.com/forss/sets/soulhack")).toEqual({ kind: "set", url: "https://soundcloud.com/forss/sets/soulhack" });
    expect(parseSoundCloudUrl("https://on.soundcloud.com/AbC12")).toEqual({ kind: "track", url: "https://on.soundcloud.com/AbC12" });
    expect(parseSoundCloudUrl("https://api.soundcloud.com/tracks/293")).toEqual({ kind: "trackId", id: "293" });
  });

  it("turns down other SoundCloud pages and ignores other sites", () => {
    expect(parseSoundCloudUrl("https://soundcloud.com/forss")).toBe("unsupported");
    expect(parseSoundCloudUrl("https://soundcloud.com/forss/likes")).toBe("unsupported");
    expect(parseSoundCloudUrl("https://soundcloud.com/discover/sets/x")).toBe("unsupported");
    expect(parseSoundCloudUrl("https://soundcloud.com/forss/flickermood/s-secret")).toBe("unsupported");
    expect(parseSoundCloudUrl("https://example.com/forss/flickermood")).toBeNull();
    expect(parseSoundCloudUrl("flickermood")).toBeNull();
  });
});

describe("resolveSoundCloud", () => {
  it("reads a track from its page and remembers its still and page", async () => {
    stubFetch({ "https://soundcloud.com/forss/flickermood": html(page("sound", fullSound(293, "Flickermood"))) });
    const result = await resolveSoundCloud({ kind: "track", url: "https://soundcloud.com/forss/flickermood" });
    expect(result).toEqual({ ok: true, tracks: [{ videoId: "sc:293", title: "Flickermood", author: "Forss", durationSec: 213.89 }] });
    expect(thumbUrl("sc:293")).toBe("https://i1.sndcdn.com/artworks-293-t500x500.jpg");
    expect(info("sc:293")?.pageUrl).toBe("https://soundcloud.com/forss/flickermood");
  });

  it("refuses Go+ previews and private tracks", async () => {
    stubFetch({ "https://soundcloud.com/a/b": html(page("sound", fullSound(1, "B", { policy: "SNIP" }))) });
    const snip = await resolveSoundCloud({ kind: "track", url: "https://soundcloud.com/a/b" });
    expect(snip).toEqual({ ok: false, message: expect.stringContaining("preview only") });
    stubFetch({});
    const gone = await resolveSoundCloud({ kind: "track", url: "https://soundcloud.com/a/c" });
    expect(gone.ok).toBe(false);
  });

  it("queues a whole set: later tracks from oEmbed with no length, previews dropped", async () => {
    const set = {
      kind: "playlist",
      title: "Soulhack",
      track_count: 4,
      tracks: [
        fullSound(290, "City Ports"),
        fullSound(291, "Soulhack"),
        { id: 295, kind: "track", policy: "MONETIZE" },
        { id: 296, kind: "track", policy: "SNIP" },
      ],
    };
    const fetch = stubFetch({
      "https://soundcloud.com/forss/sets/soulhack": html(page("playlist", set)),
      "https://soundcloud.com/oembed": json({ title: "Paradigm Shift by Forss", author_name: "Forss", thumbnail_url: "https://i1.sndcdn.com/a-295.jpg" }),
    });
    const result = await resolveSoundCloud({ kind: "set", url: "https://soundcloud.com/forss/sets/soulhack" });
    expect(result.ok && result.tracks.map((t) => [t.videoId, t.title, t.durationSec])).toEqual([
      ["sc:290", "City Ports", 213.89],
      ["sc:291", "Soulhack", 213.89],
      ["sc:295", "Paradigm Shift", 0],
    ]);
    expect(result.ok && result.name).toBe("Soulhack");
    expect(result.ok && result.dropped).toBe("1 track can't play outside SoundCloud");
    // Only the id-only playable track cost an oEmbed lookup.
    expect(fetch.mock.calls.filter(([url]) => String(url).includes("oembed"))).toHaveLength(1);
    expect(thumbUrl("sc:295")).toBe("https://i1.sndcdn.com/a-295.jpg");
  });
});

describe("parseVimeoUrl", () => {
  it("recognizes videos, unlisted hashes, player links and showcases", () => {
    expect(parseVimeoUrl("https://vimeo.com/76979871")).toEqual({ kind: "video", id: "76979871" });
    expect(parseVimeoUrl("https://vimeo.com/76979871/ab12cd#t=1m30s")).toEqual({ kind: "video", id: "76979871", hash: "ab12cd", startSec: 90 });
    expect(parseVimeoUrl("https://player.vimeo.com/video/76979871?h=ab12cd")).toEqual({ kind: "video", id: "76979871", hash: "ab12cd" });
    expect(parseVimeoUrl("https://vimeo.com/channels/staffpicks/76979871")).toEqual({ kind: "video", id: "76979871" });
    expect(parseVimeoUrl("https://vimeo.com/showcase/1000")).toEqual({ kind: "showcase", id: "1000" });
    expect(parseVimeoUrl("https://vimeo.com/showcase/1000/video/5")).toEqual({ kind: "video", id: "5" });
    expect(parseVimeoUrl("https://vimeo.com/staff")).toBe("unsupported");
    expect(parseVimeoUrl("https://youtu.be/x")).toBeNull();
  });
});

describe("resolveVimeo", () => {
  it("reads a video from oEmbed, keeping an unlisted hash and a start time", async () => {
    const fetch = stubFetch({
      "https://vimeo.com/api/oembed.json": json({ title: "The New Vimeo Player", author_name: "Vimeo", duration: 62, thumbnail_url: "https://i.vimeocdn.com/v.jpg" }),
    });
    const result = await resolveVimeo({ kind: "video", id: "76979871", hash: "ab12", startSec: 30 });
    expect(result).toEqual({
      ok: true,
      tracks: [{ videoId: "vimeo:76979871:ab12", title: "The New Vimeo Player", author: "Vimeo", durationSec: 62, startSec: 30 }],
    });
    expect(String(fetch.mock.calls[0]![0])).toContain(encodeURIComponent("https://vimeo.com/76979871/ab12"));
    expect(thumbUrl("vimeo:76979871:ab12")).toBe("https://i.vimeocdn.com/v.jpg");
  });

  it("explains videos that can't be embedded", async () => {
    stubFetch({ "https://vimeo.com/api/oembed.json": json({}, 403) });
    expect(await resolveVimeo({ kind: "video", id: "1" })).toEqual({ ok: false, message: expect.stringContaining("doesn't allow") });
  });

  it("lists a showcase through the API, finding its owner on the showcase page", async () => {
    const video = (id: number, embed: string, link = `https://vimeo.com/${id}`) => ({
      uri: `/videos/${id}`,
      name: `Video ${id}`,
      duration: 100 + id,
      link,
      pictures: { base_link: `https://i.vimeocdn.com/video/${id}` },
      privacy: { embed },
      user: { name: "Interaubis" },
    });
    const fetch = stubFetch({
      "https://vimeo.com/showcase/1000": html('<script>{"albumData":{"name":"Rossini Hits","user":{"uri":"/users/114553","name":"Interaubis"}}}</script>'),
      "https://api.vimeo.com/users/114553/albums/1000/videos": json({
        data: [video(1, "public"), video(2, "private"), video(3, "public", "https://vimeo.com/3/ffee00")],
        paging: { next: null },
      }),
      "https://api.vimeo.com/users/114553/albums/1000": json({ name: "Rossini Hits", metadata: { connections: { videos: { total: 3 } } } }),
    });
    const result = await resolveVimeo({ kind: "showcase", id: "1000" });
    expect(result.ok && result.tracks.map((t) => [t.videoId, t.durationSec])).toEqual([
      ["vimeo:1", 101],
      ["vimeo:3:ffee00", 103],
    ]);
    expect(result.ok && result.dropped).toBe("1 can't play on other sites");
    expect(result.ok && result.name).toBe("Rossini Hits");
    const auth = (fetch.mock.calls as unknown as [string, RequestInit][]).find(([url]) => url.startsWith("https://api.vimeo.com"))?.[1];
    expect((auth?.headers as Record<string, string>)["authorization"]).toBe("bearer test-vimeo-token");
    expect(thumbUrl("vimeo:1")).toBe("https://i.vimeocdn.com/video/1_640x360");
  });
});

describe("resolveInput and the site's lookups", () => {
  it("routes SoundCloud and Vimeo links, naming sets as playlists", async () => {
    stubFetch({
      "https://soundcloud.com/forss/sets/two": html(page("playlist", { kind: "playlist", title: "Two", track_count: 2, tracks: [fullSound(1, "A"), fullSound(2, "B")] })),
    });
    const result = await resolveInput("https://soundcloud.com/forss/sets/two");
    expect(result.ok && result.playlistName).toBe("Two");
    expect(result.ok && result.tracks).toHaveLength(2);
    expect(await resolveInput("https://soundcloud.com/forss")).toEqual({ ok: false, message: "Only SoundCloud track and set links are supported." });
    expect(await resolveInput("https://example.com/x")).toEqual({ ok: false, message: "Only YouTube, SoundCloud, Vimeo and Spotify links are supported." });
  });

  it("shows single tracks as results and sets as something to add", () => {
    expect(botLookups.classify("https://soundcloud.com/forss/flickermood")).toEqual({ kind: "video" });
    expect(botLookups.classify("https://vimeo.com/76979871")).toEqual({ kind: "video" });
    expect(botLookups.classify("https://soundcloud.com/forss/sets/soulhack")).toEqual({ kind: "collection", label: "SoundCloud set" });
    expect(botLookups.classify("https://vimeo.com/showcase/1000")).toEqual({ kind: "collection", label: "Vimeo showcase" });
  });
});
