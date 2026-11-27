// The parts of SoundCloud's Widget API (https://w.soundcloud.com/player/api.js) the site uses.
declare namespace SC {
  interface WidgetInstance {
    bind(event: string, listener: (e?: { currentPosition?: number; soundId?: number }) => void): void;
    load(url: string, options: Record<string, unknown> & { callback?: () => void }): void;
    play(): void;
    pause(): void;
    /** Milliseconds. */
    seekTo(ms: number): void;
    /** 0–100. */
    setVolume(volume: number): void;
    getDuration(callback: (ms: number) => void): void;
    getPosition(callback: (ms: number) => void): void;
    /** The loaded sound; `id` tells which track it is. */
    getCurrentSound(callback: (sound: { id: number; duration?: number; full_duration?: number } | null) => void): void;
  }

  interface WidgetFactory {
    (iframe: HTMLIFrameElement): WidgetInstance;
    Events: {
      READY: string;
      PLAY: string;
      PAUSE: string;
      FINISH: string;
      ERROR: string;
      PLAY_PROGRESS: string;
      LOAD_PROGRESS: string;
      SEEK: string;
    };
  }
}

interface Window {
  SC?: { Widget: SC.WidgetFactory };
}
