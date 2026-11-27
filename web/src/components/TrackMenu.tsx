// A track's rarer actions behind one ⋯ button: save to a playlist, open it on
// YouTube, copy its link. Right-clicking the row or card holding the button
// (marked `data-track-row`) opens the same menu.
import { Copy, Ellipsis, ExternalLink, ListPlus, Trash2 } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { canEdit } from "../playlists";
import { showToast } from "../store";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { Menu, MENU_ITEM } from "../ui/Menu";
import { PlaylistPicker } from "./AddToPlaylist";

export interface MenuTrack {
  videoId: string;
  title: string;
  /** Where the link should start, read when it's used (e.g. what's playing: its current position). */
  atSec?: () => number | undefined;
}

/** `https://youtu.be/<id>`, from `atSec` when that's a second or more in. */
export function youtubeLink(videoId: string, atSec?: number): string {
  const t = atSec != null ? Math.floor(atSec) : 0;
  return `https://youtu.be/${videoId}${t > 0 ? `?t=${t}` : ""}`;
}

async function copyLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    showToast("Link copied", { durationMs: 2000 });
  } catch {
    showToast("Couldn't copy the link", { durationMs: 3000 });
  }
}

/** A destructive last item, under a divider (e.g. "Remove from playlist"). */
export interface MenuRemove {
  label: string;
  run: () => void;
  disabled?: boolean;
}

type Open = { kind: "menu"; at?: { x: number; y: number } } | { kind: "playlists" };

/**
 * The ⋯ button and its menu. It also opens on right-clicks anywhere in the
 * closest `[data-track-row]` around it, except on drag handles, links, text
 * boxes and open menus, which keep their own behaviour.
 */
export function TrackMenu({
  track,
  size = "xs",
  remove,
}: {
  track: MenuTrack;
  size?: "xs" | "sm";
  remove?: MenuRemove;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(null);
  const link = () => youtubeLink(track.videoId, track.atSec?.());

  useEffect(() => {
    const row = button.current?.closest<HTMLElement>("[data-track-row]");
    if (!row) return;
    const onContextMenu = (e: MouseEvent) => {
      if ((e.target as Element).closest?.("[data-handle], a, input, textarea, [role=menu]")) return;
      e.preventDefault();
      setOpen({ kind: "menu", at: { x: e.clientX, y: e.clientY } });
    };
    row.addEventListener("contextmenu", onContextMenu);
    return () => row.removeEventListener("contextmenu", onContextMenu);
  }, []);

  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        size={size}
        icon
        aria-label={`More for ${track.title}`}
        title="More"
        aria-haspopup="menu"
        aria-expanded={open != null}
        onClick={() => setOpen(open ? null : { kind: "menu" })}
      >
        <Ellipsis class="size-4" />
      </Button>
      {open?.kind === "menu" && button.current && (
        <Menu anchor={button.current} at={open.at} onClose={close} widthPx={remove ? 208 : 180}>
          {canEdit.value && (
            <button type="button" role="menuitem" class={MENU_ITEM} onClick={() => setOpen({ kind: "playlists" })}>
              <ListPlus class="size-4 text-muted" /> Save to playlist…
            </button>
          )}
          <a
            role="menuitem"
            class={MENU_ITEM}
            href={link()}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              // The position may have moved on since the menu opened.
              e.currentTarget.href = link();
              close();
            }}
          >
            <ExternalLink class="size-4 text-muted" /> Open on YouTube
          </a>
          <button
            type="button"
            role="menuitem"
            class={MENU_ITEM}
            onClick={() => {
              close();
              void copyLink(link());
            }}
          >
            <Copy class="size-4 text-muted" /> Copy link
          </button>
          {remove && (
            <>
              <div class="-mx-1 my-1 border-t border-line" role="separator" />
              <button
                type="button"
                role="menuitem"
                disabled={remove.disabled}
                class={cn(MENU_ITEM, "text-danger disabled:cursor-not-allowed disabled:opacity-50")}
                onClick={() => {
                  close();
                  remove.run();
                }}
              >
                <Trash2 class="size-4" /> {remove.label}
              </button>
            </>
          )}
        </Menu>
      )}
      {open?.kind === "playlists" && button.current && (
        <PlaylistPicker anchor={button.current} videoIds={[track.videoId]} onClose={close} />
      )}
    </>
  );
}
