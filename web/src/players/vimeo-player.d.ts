// The parts of Vimeo's Player SDK (https://player.vimeo.com/api/player.js) the site uses.
declare namespace Vimeo {
  interface Options {
    id?: number;
    url?: string;
    autoplay?: boolean;
    controls?: boolean;
    dnt?: boolean;
    keyboard?: boolean;
    playsinline?: boolean;
    portrait?: boolean;
    title?: boolean;
    byline?: boolean;
    responsive?: boolean;
    width?: number;
  }

  class Player {
    constructor(element: HTMLElement, options: Options);
    ready(): Promise<void>;
    on(event: string, callback: (data: { seconds?: number; duration?: number; name?: string; message?: string }) => void): void;
    loadVideo(options: number | string | { url: string }): Promise<unknown>;
    play(): Promise<void>;
    pause(): Promise<void>;
    setCurrentTime(seconds: number): Promise<number>;
    getDuration(): Promise<number>;
    setPlaybackRate(rate: number): Promise<number>;
    /** 0–1. */
    setVolume(volume: number): Promise<number>;
    setMuted(muted: boolean): Promise<boolean>;
    destroy(): Promise<void>;
  }
}

interface Window {
  Vimeo?: { Player: typeof Vimeo.Player };
}
