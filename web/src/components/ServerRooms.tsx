// The start page's rooms for someone signed in with Discord: every room in
// their servers they can see, refreshed every 15 s while the page is visible.
import { Hash, LoaderCircle, Pause, Play, Users } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import { dropAccount } from "../account";
import { openSavedRoom } from "../room";

const REFRESH_MS = 15_000;

interface RoomSummary {
  sessionId: string;
  channelName?: string;
  playing?: { title: string; author: string; paused: boolean };
  watching: number;
  queued: number;
}

interface ServerRoomsData {
  name: string;
  servers: { guildName: string; rooms: RoomSummary[] }[];
}

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ok"; data: ServerRoomsData };

function useServerRooms(account: string): Load {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const fetchRooms = async () => {
      window.clearTimeout(timer);
      try {
        const res = await fetch("/api/rooms", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ account }),
        });
        if (!alive) return;
        if (res.status === 401) {
          dropAccount();
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as ServerRoomsData;
        if (alive) setLoad({ kind: "ok", data });
      } catch {
        // Keep showing the last list; say so only when there's none.
        if (alive) setLoad((l) => (l.kind === "ok" ? l : { kind: "error" }));
      }
      if (alive && document.visibilityState === "visible") timer = window.setTimeout(fetchRooms, REFRESH_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchRooms();
      else window.clearTimeout(timer);
    };
    void fetchRooms();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [account]);
  return load;
}

/** `exclude` is the room already on screen (a link's). */
export function ServerRooms({ account, exclude, disabled }: { account: string; exclude?: string; disabled: boolean }) {
  const load = useServerRooms(account);
  if (load.kind === "loading") {
    return (
      <p class="flex items-center gap-2 px-2 py-3 text-sm text-muted">
        <LoaderCircle class="size-4 animate-spin" /> Finding your rooms…
      </p>
    );
  }
  if (load.kind === "error") return <p class="px-2 py-3 text-sm text-muted">Couldn't load your rooms. Retrying…</p>;
  const servers = load.data.servers
    .map((s) => ({ ...s, rooms: s.rooms.filter((r) => r.sessionId !== exclude) }))
    .filter((s) => s.rooms.length > 0);
  if (servers.length === 0) {
    return (
      <p class="px-2 py-3 text-sm text-muted">
        {exclude ? "No other rooms" : "No rooms yet"} in your servers. Use <code class="rounded bg-raised px-1 text-ink">/play</code> in a channel to start
        one.
      </p>
    );
  }
  return (
    <div class="flex flex-col gap-3">
      {servers.map((server) => (
        <div key={server.guildName}>
          <h3 class="truncate px-2 text-xs font-medium text-muted">{server.guildName}</h3>
          <ul class="mt-1 flex flex-col gap-0.5">
            {server.rooms.map((room) => (
              <ServerRoomRow key={room.sessionId} room={room} disabled={disabled} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function ServerRoomRow({ room, disabled }: { room: RoomSummary; disabled: boolean }) {
  const channel = room.channelName ? `#${room.channelName}` : "Room";
  const playing = room.playing;
  const live = playing && !playing.paused;
  const detail = playing
    ? `${playing.title}${playing.author ? ` · ${playing.author}` : ""}`
    : room.queued > 0
      ? `${room.queued} queued`
      : "Nothing playing";
  return (
    <li class="group">
      <button
        type="button"
        class="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised disabled:cursor-wait"
        disabled={disabled}
        onClick={() => openSavedRoom(room.sessionId)}
      >
        <span
          class={`flex size-9 shrink-0 items-center justify-center rounded-md ${live ? "bg-accent/15 text-accent" : "bg-raised text-muted group-hover:bg-surface"}`}
        >
          {live ? <Play class="size-4" /> : playing ? <Pause class="size-4" /> : <Hash class="size-4" />}
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-medium">{channel}</span>
          <span class="block truncate text-xs text-muted">{detail}</span>
        </span>
        {room.watching > 0 && (
          <span class="flex shrink-0 items-center gap-1 pl-2 text-xs text-muted" title={`${room.watching} watching`}>
            <Users class="size-3.5" /> {room.watching}
          </span>
        )}
      </button>
    </li>
  );
}
