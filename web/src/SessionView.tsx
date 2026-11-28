import { useSignalEffect } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { Search } from "lucide-preact";
import { openBox } from "./commandBox";
import { CommandBox } from "./components/CommandBox";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { Logo } from "./components/Logo";
import { Members } from "./components/Members";
import { NowPlaying } from "./components/NowPlaying";
import { PlayerFrame } from "./components/PlayerFrame";
import { Playlists } from "./components/Playlists";
import { Sidebar } from "./components/Sidebar";
import { ShortcutsHelp, useKeyboardShortcuts, useShortcutsDialog } from "./components/Shortcuts";
import { Stats } from "./components/Stats";
import { Toast } from "./components/Toast";
import { fullscreen, session, theater } from "./store";
import { cn } from "./ui/cn";

const APP_TITLE = "piccolinoh";

/** "▶ Song — #channel — piccolinoh" in the browser tab, so the room is findable among tabs. */
function useNowPlayingTitle(): void {
  useSignalEffect(() => {
    const current = session.value?.current;
    const channel = session.value?.channelName;
    const icon = current?.pausedAtPositionSec != null ? "⏸" : "▶";
    const parts = [current && `${icon} ${current.title}`, channel && `#${channel}`, APP_TITLE];
    document.title = parts.filter(Boolean).join(" — ");
  });
  useEffect(
    () => () => {
      document.title = APP_TITLE;
    },
    [],
  );
}

/** Which Discord channel this room belongs to: each text channel has its own room. */
function ChannelName() {
  const name = session.value?.channelName;
  if (!name) return null;
  return (
    <span class="ml-3 min-w-0 truncate border-l border-white/10 pl-3 text-sm text-muted" title={`This room belongs to #${name} on Discord`}>
      #{name}
    </span>
  );
}

export function SessionView() {
  useNowPlayingTitle();
  const [shortcutsRef, openShortcuts] = useShortcutsDialog();
  useKeyboardShortcuts(openShortcuts);
  const wide = theater.value;
  return (
    <>
      <ConnectionBanner />
      <CommandBox />
      <header class="flex h-(--header-h) items-center px-4 lg:px-6">
        <Logo />
        <ChannelName />
        <button
          type="button"
          class="ml-auto flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-sm text-muted transition-colors hover:border-muted/60 hover:text-ink sm:w-64"
          aria-label="Search or run a command"
          title="Search or run a command (/ or Ctrl+K)"
          onClick={() => openBox()}
        >
          <Search class="size-4 shrink-0" />
          <span class="hidden sm:inline">Search or /command</span>
          <kbd class="ml-auto hidden rounded border border-line px-1.5 text-[11px] leading-4 pointer-fine:sm:inline">/</kbd>
        </button>
        {/* Shortcuts only matter with a keyboard; hide the button on touch screens. */}
        <div class="ml-1 hidden pointer-fine:block">
          <ShortcutsHelp dialogRef={shortcutsRef} />
        </div>
      </header>
      {/*
        One grid for everything, so on phones the player can stay pinned while the page scrolls.
        Wide screens get four columns: two flexible gutters around the player and the sidebar,
        so the pair stays centred and the player can also span the whole width (theater mode).
        Only classes change between modes; moving the player in the DOM would reload the video.
      */}
      <div
        class={cn(
          "grid gap-4 px-4 pb-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,var(--player-w))_var(--side-w)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-6 lg:px-0 lg:pb-6",
          !wide && "lg:pt-2",
        )}
      >
        <main class="contents">
          <div
            class={cn(
              "sticky top-0 z-10 -mx-4 bg-bg/95 px-4 py-2 backdrop-blur lg:static lg:m-0 lg:p-0 lg:backdrop-blur-none",
              wide ? "lg:col-span-full lg:bg-black" : "lg:col-start-2 lg:bg-transparent",
            )}
          >
            <PlayerFrame theater={wide} />
          </div>
          {/*
            On phones this column and the sidebar dissolve into the grid (display: contents) so the
            queue can sit right under the controls: player, Now playing, queue, the rest, past sessions.
          */}
          <div class="flex min-w-0 flex-col gap-4 max-lg:contents lg:col-start-2">
            {/* Only with a track: an empty wrapper would still take a gap. */}
            {session.value?.current && (
              <div class="min-w-0 max-lg:order-1">
                <NowPlaying />
              </div>
            )}
            <div class="flex min-w-0 flex-col gap-4 max-lg:order-3">
              <Members />
              <Playlists />
              <Stats />
            </div>
          </div>
        </main>
        <Sidebar theater={wide} />
      </div>
      {/* In fullscreen only the stage is shown, so the stage renders the toast instead. */}
      {!fullscreen.value && <Toast />}
    </>
  );
}
