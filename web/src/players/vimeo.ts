// Vimeo's player, display-only like the YouTube frame. It can play a little
// fast or slow only on videos whose owner pays for it; elsewhere setPlaybackRate
// fails, the rate stays 1 and drift is fixed by seeks.
import { Clock, loadScript, makeHost, type MediaPlayer, type PlayerEvents, type PlayState } from "./types";

const PLAYER_API_URL = "https://player.vimeo.com/api/player.js";

/** `vimeo:<id>` or `vimeo:<id>:<hash>` (unlisted) as a link the player takes. */
function videoUrl(videoId: string): string {
  const [, id, hash] = videoId.split(":");
  return `https://vimeo.com/${id}${hash ? `/${hash}` : ""}`;
}

/** Errors that mean the video won't play here at all, rather than a hiccup. */
const BLOCKING = new Set(["PrivacyError", "NotFoundError", "PasswordError", "UnsupportedError"]);

export async function createVimeoPlayer(container: HTMLElement, events: PlayerEvents, firstId: string): Promise<MediaPlayer> {
  await loadScript(PLAYER_API_URL);
  const host = makeHost(container);
  const target = document.createElement("div");
  target.className = "size-full";
  host.appendChild(target);

  const player = new window.Vimeo!.Player(target, {
    url: videoUrl(firstId),
    autoplay: false,
    controls: false,
    dnt: true,
    keyboard: false,
    playsinline: true,
    portrait: false,
    title: false,
    byline: false,
  });
  await player.ready();
  const iframe = target.querySelector("iframe");
  if (iframe) {
    iframe.tabIndex = -1;
    iframe.setAttribute("aria-hidden", "true");
  }

  const clock = new Clock();
  let state: PlayState = "idle";
  let rate = 1;
  let loadedId = firstId;
  let generation = 0;
  let volume = { level: 100, muted: false };
  /** Set while a video loads to play: a "pause" on the way there isn't anyone pausing it. */
  let starting = false;

  const setState = (next: PlayState) => {
    if (starting && next === "paused") return;
    if (next === "playing") starting = false;
    clock.running = next === "playing";
    if (next === state) return;
    state = next;
    events.onState(next);
  };
  const applyVolume = () => {
    void player.setVolume(volume.level / 100).catch(() => {});
    void player.setMuted(volume.muted || volume.level === 0).catch(() => {});
  };
  const reportDuration = () => {
    const id = loadedId;
    void player.getDuration().then((sec) => {
      if (id === loadedId && sec > 0) events.onDuration(id, sec);
    }, () => {});
  };
  const quietly = (p: Promise<unknown>) => void p.catch(() => {});

  player.on("timeupdate", (d) => {
    if (d.seconds != null) clock.set(d.seconds);
  });
  player.on("play", () => setState("playing"));
  player.on("playing", () => setState("playing"));
  player.on("pause", () => setState("paused"));
  player.on("bufferstart", () => setState("buffering"));
  player.on("bufferend", () => {
    if (state === "buffering") setState("playing");
  });
  player.on("ended", () => setState("idle"));
  player.on("error", (e) => events.onError(0, BLOCKING.has(e.name ?? "")));
  applyVolume();

  const start = (startSec: number, paused: boolean) => {
    clock.set(startSec);
    applyVolume();
    rate = 1;
    quietly(player.setCurrentTime(startSec));
    if (paused) {
      starting = false;
      quietly(player.pause());
      setState("paused");
    } else {
      quietly(player.play());
    }
    reportDuration();
  };

  let firstLoad = true;
  return {
    host,
    load(videoId, startSec, paused) {
      const gen = ++generation;
      loadedId = videoId;
      setState("buffering");
      starting = !paused;
      if (firstLoad && videoId === firstId) {
        firstLoad = false;
        start(startSec, paused);
        return;
      }
      firstLoad = false;
      player.loadVideo({ url: videoUrl(videoId) }).then(
        () => {
          if (gen === generation) start(startSec, paused);
        },
        (err: { name?: string }) => {
          if (gen === generation) events.onError(0, BLOCKING.has(err?.name ?? ""));
        },
      );
    },
    stop() {
      generation++;
      starting = false;
      quietly(player.pause());
      setState("idle");
    },
    play: () => quietly(player.play()),
    pause() {
      starting = false;
      quietly(player.pause());
    },
    seek(sec) {
      clock.set(sec);
      quietly(player.setCurrentTime(sec));
    },
    time: () => clock.read(),
    state: () => state,
    setRate(next) {
      player.setPlaybackRate(next).then(
        (applied) => {
          rate = applied ?? next;
        },
        () => {
          rate = 1;
        },
      );
    },
    rate: () => rate,
    setVolume(level, muted) {
      volume = { level, muted };
      applyVolume();
    },
    destroy() {
      generation++;
      quietly(player.destroy());
      host.remove();
    },
  };
}
