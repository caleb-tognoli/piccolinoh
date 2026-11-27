// SoundCloud's widget: its visual player (big artwork, waveform), display-only
// like the YouTube frame. It can't change speed, so drift is fixed by seeks.
import { Clock, loadScript, makeHost, type MediaPlayer, type PlayerEvents, type PlayState } from "./types";

const WIDGET_API_URL = "https://w.soundcloud.com/player/api.js";
const WIDGET_OPTIONS = {
  visual: true,
  auto_play: false,
  show_comments: false,
  show_teaser: false,
  hide_related: true,
  show_reposts: false,
  buying: false,
  sharing: false,
  download: false,
  show_playcount: false,
};

/** How long after a seek, or after a loaded track starts, the widget's own pauses are ignored. */
const SETTLE_MS = 2000;
/** The same while a track is still loading. */
const LOAD_SETTLE_MS = 15_000;

const trackUrl = (videoId: string) => `https://api.soundcloud.com/tracks/${videoId.slice(3)}`;

function widgetSrc(url: string): string {
  const params = new URLSearchParams({ url, ...Object.fromEntries(Object.entries(WIDGET_OPTIONS).map(([k, v]) => [k, String(v)])) });
  return `https://w.soundcloud.com/player/?${params}`;
}

export async function createSoundCloudPlayer(container: HTMLElement, events: PlayerEvents, firstId: string): Promise<MediaPlayer> {
  await loadScript(WIDGET_API_URL);
  const host = makeHost(container);
  const iframe = document.createElement("iframe");
  iframe.allow = "autoplay; encrypted-media";
  iframe.tabIndex = -1;
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("frameborder", "0");
  // The widget only starts from a track in its URL; later tracks are loaded into it.
  iframe.src = widgetSrc(trackUrl(firstId));
  host.appendChild(iframe);

  const widget = window.SC!.Widget(iframe);
  const Events = window.SC!.Widget.Events;
  const clock = new Clock();
  let state: PlayState = "idle";
  let loadedId = firstId;
  /** Bumped on every load, so callbacks for a track that's been replaced are ignored. */
  let generation = 0;
  let volume = { level: 100, muted: false };
  /** Whether the room wants this widget playing (our last play or pause request). */
  let wantPlay = false;
  /**
   * The widget pauses itself while it loads a track and on every seek, and
   * doesn't always carry on. Until then a pause isn't anyone pausing it: it's
   * not reported, and the widget is told to play again.
   */
  let settlingUntil = 0;
  const settle = (ms: number) => {
    settlingUntil = performance.now() + ms;
  };

  const setState = (next: PlayState) => {
    clock.running = next === "playing";
    if (next === state) return;
    state = next;
    events.onState(next);
  };
  const applyVolume = () => widget.setVolume(volume.muted ? 0 : volume.level);
  /** Right after a load the widget may still answer for the previous track, so the sound's id is checked. */
  const reportDuration = () => {
    const id = loadedId;
    widget.getCurrentSound((sound) => {
      if (id !== loadedId || !sound || `sc:${sound.id}` !== id) return;
      const ms = sound.full_duration ?? sound.duration ?? 0;
      if (ms > 0) events.onDuration(id, ms / 1000);
    });
  };

  await new Promise<void>((resolve) => widget.bind(Events.READY, () => resolve()));
  widget.bind(Events.PLAY_PROGRESS, (e) => {
    if (e?.currentPosition != null) clock.set(e.currentPosition / 1000);
  });
  widget.bind(Events.PLAY, () => {
    setState("playing");
    reportDuration();
  });
  widget.bind(Events.PAUSE, () => {
    if (wantPlay && performance.now() < settlingUntil) {
      widget.play();
      return;
    }
    setState("paused");
  });
  widget.bind(Events.FINISH, () => setState("idle"));
  widget.bind(Events.ERROR, () => events.onError(0, true));
  applyVolume();

  /** Settles a freshly loaded track where the room is. */
  const start = (startSec: number, paused: boolean) => {
    clock.set(startSec);
    applyVolume();
    wantPlay = !paused;
    settle(SETTLE_MS);
    if (startSec > 0) widget.seekTo(startSec * 1000);
    if (paused) setState("paused");
    else widget.play();
    reportDuration();
  };

  let firstLoad = true;
  return {
    host,
    load(videoId, startSec, paused) {
      const gen = ++generation;
      loadedId = videoId;
      setState("buffering");
      wantPlay = !paused;
      settle(LOAD_SETTLE_MS);
      if (firstLoad && videoId === firstId) {
        // Already in the widget from its URL.
        firstLoad = false;
        start(startSec, paused);
        return;
      }
      firstLoad = false;
      widget.load(trackUrl(videoId), {
        ...WIDGET_OPTIONS,
        callback: () => {
          if (gen === generation) start(startSec, paused);
        },
      });
    },
    stop() {
      generation++;
      wantPlay = false;
      widget.pause();
      setState("idle");
    },
    play() {
      wantPlay = true;
      widget.play();
    },
    pause() {
      wantPlay = false;
      widget.pause();
    },
    seek(sec) {
      clock.set(sec);
      settle(SETTLE_MS);
      widget.seekTo(sec * 1000);
    },
    time: () => clock.read(),
    state: () => state,
    setRate: () => {},
    rate: () => 1,
    setVolume(level, muted) {
      volume = { level, muted };
      applyVolume();
    },
    destroy() {
      generation++;
      host.remove();
    },
  };
}
