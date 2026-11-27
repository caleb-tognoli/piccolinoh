// One embedded player per source (YouTube, SoundCloud, Vimeo) behind the same
// small interface, so the sync loop in ../player.ts doesn't care which plays.

export type PlayState = "playing" | "paused" | "buffering" | "idle";

export interface PlayerEvents {
  /** The player settled into a new state. */
  onState(state: PlayState): void;
  /** It can't play the track; `blocked` when that's for good (embedding off, gone). */
  onError(code: number, blocked: boolean): void;
  /** The loaded track's length, as the player knows it. */
  onDuration(videoId: string, sec: number): void;
}

export interface MediaPlayer {
  /** Shown while this source plays, hidden otherwise. */
  readonly host: HTMLElement;
  /** Loads a track at `startSec`, playing unless `paused`. */
  load(videoId: string, startSec: number, paused: boolean): void;
  stop(): void;
  play(): void;
  pause(): void;
  seek(sec: number): void;
  /** Current position in seconds, read synchronously. */
  time(): number;
  state(): PlayState;
  /** A suggestion: players that can't change speed stay at 1, read it back with rate(). */
  setRate(rate: number): void;
  rate(): number;
  setVolume(level: number, muted: boolean): void;
  destroy(): void;
}

/** Most players report their position every few hundred ms; between reports it's extrapolated, for at most this long. */
export const EXTRAPOLATE_MAX_SEC = 1;

const scripts = new Map<string, Promise<void>>();

/** Loads an external player API once. */
export function loadScript(src: string): Promise<void> {
  let loading = scripts.get(src);
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scripts.delete(src);
        reject(new Error(`couldn't load ${src}`));
      };
      document.head.appendChild(script);
    });
    scripts.set(src, loading);
  }
  return loading;
}

/** A full-size box for one source's player inside the stage. */
export function makeHost(container: HTMLElement): HTMLElement {
  const host = document.createElement("div");
  host.className = "absolute inset-0";
  host.hidden = true;
  container.appendChild(host);
  return host;
}

/**
 * Position from the player's last report, moved on while playing (capped, so a
 * stalled player still reads as stalled).
 */
export class Clock {
  private sec = 0;
  private at = performance.now();
  running = false;

  set(sec: number): void {
    this.sec = sec;
    this.at = performance.now();
  }

  read(): number {
    if (!this.running) return this.sec;
    return this.sec + Math.min(EXTRAPOLATE_MAX_SEC, (performance.now() - this.at) / 1000);
  }
}
