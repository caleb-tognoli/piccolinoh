// YouTube's IFrame player.
import { loadScript, makeHost, type MediaPlayer, type PlayerEvents, type PlayState } from "./types";

const IFRAME_API_URL = "https://www.youtube.com/iframe_api";
// YT.PlayerState values
const PLAYING = 1;
const PAUSED = 2;
const BUFFERING = 3;

let apiReady: Promise<void> | null = null;

function ensureIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (apiReady) return apiReady;
  apiReady = new Promise<void>((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve();
    loadScript(IFRAME_API_URL).catch((err: unknown) => {
      apiReady = null;
      reject(err as Error);
    });
  });
  return apiReady;
}

function toState(state: number): PlayState {
  if (state === PLAYING) return "playing";
  if (state === PAUSED) return "paused";
  if (state === BUFFERING) return "buffering";
  return "idle";
}

export async function createYouTubePlayer(container: HTMLElement, events: PlayerEvents): Promise<MediaPlayer> {
  await ensureIframeApi();
  const host = makeHost(container);
  const target = document.createElement("div");
  host.appendChild(target);

  const player = await new Promise<YT.Player>((resolve) => {
    const p = new window.YT!.Player(target, {
      height: "100%",
      width: "100%",
      // The frame is display-only: playback changes made inside it never reach the server,
      // so everyone drives the room from our own controls instead.
      playerVars: { controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, rel: 0, playsinline: 1, autoplay: 0 },
      events: {
        onReady: (ev) => {
          const iframe = ev.target.getIframe();
          iframe.tabIndex = -1;
          iframe.setAttribute("aria-hidden", "true");
          resolve(p);
        },
        onStateChange: (ev) => events.onState(toState(ev.data)),
        onError: (ev) => events.onError(ev.data, ev.data === 101 || ev.data === 150),
      },
    });
  });

  return {
    host,
    load(videoId, startSec, paused) {
      // loadVideoById autoplays, so a paused room only cues the track.
      if (paused) player.cueVideoById({ videoId, startSeconds: startSec });
      else player.loadVideoById({ videoId, startSeconds: startSec });
    },
    stop: () => player.stopVideo(),
    play: () => player.playVideo(),
    pause: () => player.pauseVideo(),
    seek: (sec) => player.seekTo(sec, true),
    time: () => player.getCurrentTime(),
    state: () => toState(player.getPlayerState()),
    setRate: (rate) => player.setPlaybackRate(rate),
    rate: () => player.getPlaybackRate(),
    setVolume(level, muted) {
      player.setVolume(level);
      // YouTube's setVolume(0) isn't reliably silent, so a zero level mutes as well.
      if (muted || level === 0) player.mute();
      else player.unMute();
    },
    destroy() {
      player.destroy();
      host.remove();
    },
  };
}
