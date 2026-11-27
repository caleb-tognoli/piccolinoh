import { effect } from "@preact/signals";
import { sourceOf, type Source } from "./lib/media";
import { trackPosition, type WSClient } from "./net";
import { createSoundCloudPlayer } from "./players/soundcloud";
import type { MediaPlayer, PlayerEvents, PlayState } from "./players/types";
import { createVimeoPlayer } from "./players/vimeo";
import { createYouTubePlayer } from "./players/youtube";
import type { SerializedSession } from "./protocol";
import { hideToast, lagging, muted, playerVolume, session, showToast, volume } from "./store";

const SYNC_INTERVAL_MS = 2000;
/** Further off than this, jump straight to the room's position. */
const SEEK_THRESHOLD_SEC = 2.0;
/** Closer than SEEK_THRESHOLD_SEC but further than this, drift back by playing a little fast or slow. */
const NUDGE_START_SEC = 0.3;
const NUDGE_STOP_SEC = 0.1;
const NUDGE_RATE_DELTA = 0.05;
const NUDGE_CHECK_MS = 250;
const RECONCILE_GRACE_MS = 1000;
const STALL_THRESHOLD_MS = 5000;
const RECONCILE_TOAST_MS = 4000;
const RECONCILE_TOAST = "Controls are shared. Use the buttons below, or leave the session to watch on your own.";
const CATCHING_UP_TOAST = "Catching up to the room…";

const CREATE: Record<Source, (container: HTMLElement, events: PlayerEvents, firstId: string) => Promise<MediaPlayer>> = {
  youtube: (container, events) => createYouTubePlayer(container, events),
  soundcloud: createSoundCloudPlayer,
  vimeo: createVimeoPlayer,
};

function derivedPosition(s: SerializedSession | null): number {
  return s?.current ? trackPosition(s.current) : 0;
}

/**
 * Keeps the stage in step with the room: one embedded player per source,
 * made the first time a track from it plays, with the one for the current
 * track shown and the others stopped and hidden.
 */
export function attachPlayer(container: HTMLElement, ws: WSClient): () => void {
  const players = new Map<Source, MediaPlayer>();
  const creating = new Set<Source>();
  let detached = false;
  /** The player of the current track, once it has loaded it. */
  let player: MediaPlayer | null = null;
  let lastEpoch = -1;
  let lastVideoId: string | null = null;
  let lastPaused = false;
  let lastActualTime = 0;
  let lastActualUpdateAt = performance.now();
  let reconcileTimer: number | null = null;
  /** 0 at normal speed, else +1 / -1 while playing fast / slow to close a small drift. */
  let nudge: 0 | 1 | -1 = 0;
  let nudgeTimer: number | null = null;
  /** Some videos only offer YouTube's 0.25 steps, and SoundCloud none; then small drift is left alone. */
  let canNudge = true;
  /** Tracks whose length this browser already told the room. */
  const lengthsSent = new Set<string>();

  function eventsFor(source: Source): PlayerEvents {
    const mine = () => player !== null && players.get(source) === player;
    return {
      onState: (state) => {
        if (mine()) onStateChange(state);
      },
      onError: (code, blocked) => {
        const s = session.value;
        if (!mine() || !s?.current) return;
        if (blocked) ws.send({ type: "playbackError", videoId: s.current.videoId, code });
        else console.warn(`${source} player error`, code);
      },
      onDuration: (videoId, sec) => {
        const cur = session.value?.current;
        // Only lengths the room doesn't know yet (a SoundCloud set's later tracks).
        if (cur?.videoId !== videoId || cur.durationSec > 0 || lengthsSent.has(videoId)) return;
        lengthsSent.add(videoId);
        ws.send({ type: "length", videoId, durationSec: sec });
      },
    };
  }

  function ensurePlayer(source: Source, firstId: string): void {
    if (creating.has(source)) return;
    creating.add(source);
    CREATE[source](container, eventsFor(source), firstId).then(
      (made) => {
        if (detached) {
          made.destroy();
          return;
        }
        players.set(source, made);
        applyVolume();
        applyServerState();
      },
      (err: unknown) => {
        creating.delete(source);
        console.warn(`couldn't start the ${source} player`, err);
      },
    );
  }

  function applyServerState(): void {
    const s = session.value;
    if (!s) return;
    if (s.epoch < lastEpoch) return;
    const epochBumped = s.epoch > lastEpoch;
    lastEpoch = s.epoch;

    const videoId = s.current?.videoId ?? null;
    const paused = s.current?.pausedAtPositionSec != null;

    if (videoId !== lastVideoId) {
      stopNudge();
      if (!videoId) {
        player?.stop();
        lastVideoId = null;
        return;
      }
      const source = sourceOf(videoId);
      const next = players.get(source);
      if (next !== player && player) {
        player.stop();
        player.host.hidden = true;
      }
      if (!next) {
        // Its player loads first; this runs again once it's ready.
        player = null;
        ensurePlayer(source, videoId);
        return;
      }
      player = next;
      player.host.hidden = false;
      lastVideoId = videoId;
      lastPaused = paused;
      canNudge = true;
      player.load(videoId, derivedPosition(s), paused);
      return;
    }

    if (!videoId || !player) return;

    if (paused !== lastPaused) {
      lastPaused = paused;
      stopNudge();
      if (paused) {
        player.pause();
      } else {
        player.seek(derivedPosition(s));
        player.play();
      }
      return;
    }

    // Same video, same paused state — only seek in response to a real
    // server-side epoch bump (e.g. a /seek control). For no-op session
    // reference changes (queue edits, presence-driven re-renders),
    // leave drift correction to the 2 s sync loop.
    if (!epochBumped) return;
    const expected = derivedPosition(s);
    if (Math.abs(expected - player.time()) > SEEK_THRESHOLD_SEC) {
      stopNudge();
      player.seek(expected);
    }
  }

  function stopNudge(): void {
    if (nudgeTimer != null) {
      window.clearTimeout(nudgeTimer);
      nudgeTimer = null;
    }
    if (nudge === 0) return;
    nudge = 0;
    player?.setRate(1);
  }

  /**
   * Brings a playing video back to the room's position: a seek for big gaps, otherwise a
   * few seconds at 0.95x or 1.05x (YouTube keeps the pitch), which is smoother than a jump.
   */
  function correctDrift(): void {
    if (!player) return;
    const s = session.value;
    if (!s?.current || player.state() !== "playing" || lagging.value) {
      stopNudge();
      return;
    }
    if (nudge !== 0 && player.rate() === 1) {
      // The player rounded our rate back to 1x: this video can't be nudged.
      canNudge = false;
      nudge = 0;
    }
    const drift = player.time() - derivedPosition(s); // > 0: ahead of the room
    const off = Math.abs(drift);
    if (off > SEEK_THRESHOLD_SEC) {
      stopNudge();
      player.seek(derivedPosition(s));
      return;
    }
    const direction = drift > 0 ? -1 : 1;
    if (nudge === 0) {
      if (off <= NUDGE_START_SEC || !canNudge) return;
      nudge = direction;
      player.setRate(1 + direction * NUDGE_RATE_DELTA);
    } else if (off <= NUDGE_STOP_SEC || direction !== nudge) {
      stopNudge();
      return;
    }
    // Check often while nudging so we stop on target instead of overshooting.
    if (nudgeTimer != null) window.clearTimeout(nudgeTimer);
    nudgeTimer = window.setTimeout(() => {
      nudgeTimer = null;
      correctDrift();
    }, NUDGE_CHECK_MS);
  }

  /**
   * True only when the frame is settled in the opposite play state to the room, which is what
   * a click on the video does. Loading, buffering, cued and ended are the player's own
   * transitions (every track change passes through them), not someone taking control.
   */
  function divergesFromRoom(state: PlayState): boolean {
    const cur = session.value?.current;
    if (!cur) return false;
    const serverPlaying = cur.pausedAtPositionSec == null;
    return (serverPlaying && state === "paused") || (!serverPlaying && state === "playing");
  }

  function onStateChange(state: PlayState): void {
    if (!player) return;
    if (state !== "playing" && state !== "paused") return;

    if (!divergesFromRoom(state)) {
      if (reconcileTimer != null) {
        window.clearTimeout(reconcileTimer);
        reconcileTimer = null;
      }
      return;
    }

    if (reconcileTimer != null) return;
    reconcileTimer = window.setTimeout(() => {
      reconcileTimer = null;
      const cur = session.value?.current;
      if (!cur || !player) return;
      // The room may have caught up (or a new track started loading) during the grace period.
      if (!divergesFromRoom(player.state())) return;
      stopNudge();
      player.seek(derivedPosition(session.value));
      if (cur.pausedAtPositionSec == null) player.play();
      else player.pause();
      showToast(RECONCILE_TOAST, { durationMs: RECONCILE_TOAST_MS });
    }, RECONCILE_GRACE_MS);
  }

  function applyVolume(): void {
    const level = playerVolume(volume.value);
    for (const p of players.values()) p.setVolume(level, muted.value);
  }

  const unsubSession = effect(() => {
    // Subscribe to session changes.
    session.value;
    applyServerState();
  });

  const unsubVolume = effect(() => {
    // Subscribe to both, then set every player.
    volume.value;
    muted.value;
    applyVolume();
  });

  const syncTimer = window.setInterval(() => {
    if (!player) return;
    const s = session.value;
    if (!s?.current) return;

    const state = player.state();
    const actual = player.time();

    if (actual !== lastActualTime) {
      lastActualTime = actual;
      lastActualUpdateAt = performance.now();
      if (lagging.value) {
        lagging.value = false;
        hideToast(CATCHING_UP_TOAST);
        const expected = derivedPosition(s);
        if (Math.abs(expected - actual) > SEEK_THRESHOLD_SEC) {
          player.seek(expected);
        }
      }
    } else if ((state === "playing" || state === "buffering") && performance.now() - lastActualUpdateAt > STALL_THRESHOLD_MS) {
      if (!lagging.value) {
        lagging.value = true;
        showToast(CATCHING_UP_TOAST);
      }
      stopNudge();
      // A player can drop a play request made while it was still loading; asking again is harmless.
      if (s.current.pausedAtPositionSec == null) player.play();
      return;
    }

    // While nudging, correctDrift is already checking on its own faster timer.
    if (nudgeTimer == null) correctDrift();
  }, SYNC_INTERVAL_MS);

  return () => {
    detached = true;
    window.clearInterval(syncTimer);
    if (reconcileTimer != null) window.clearTimeout(reconcileTimer);
    if (nudgeTimer != null) window.clearTimeout(nudgeTimer);
    unsubSession();
    unsubVolume();
    for (const p of players.values()) p.destroy();
    players.clear();
    player = null;
  };
}
