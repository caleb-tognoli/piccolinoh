import { ArrowRight, CircleAlert, Hash, LoaderCircle, LogIn, X } from "lucide-preact";
import { accountName, accountToken, signIn, signInEnabled, signInProblem, signOut } from "./account";
import { Logo } from "./components/Logo";
import { ServerRooms } from "./components/ServerRooms";
import { isLive, lastVisited, type SavedRoom, tokenInfo } from "./lib/rooms";
import { joinRoom, joining, linkHash, openSavedRoom, parseHash, tokenFor } from "./room";
import { forgetRoom, savedRooms } from "./savedRooms";
import { joinError } from "./store";
import { Button } from "./ui/Button";
import { ROW_ACTIONS } from "./ui/rowActions";

export function JoinScreen() {
  const { sessionId, linkToken } = parseHash(linkHash.value);
  const account = accountToken.value;
  // A sign-in names you where no token does (the room shows your server nickname).
  const name = tokenInfo(tokenFor(sessionId, linkToken)).name ?? accountName(account);
  const error = joinError.value;
  const busy = joining.value;
  // The link's own room is on this screen already; the list offers the others.
  const others = savedRooms.value.filter((r) => r.sessionId !== sessionId);
  const showRooms = !sessionId || Boolean(error && !error.canRetry);
  const offerSignIn = !account && signInEnabled.value;

  return (
    <main class="grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_at_top,--theme(--color-accent/12%),transparent_60%)] p-6">
      <div class="flex w-full max-w-sm flex-col items-center gap-6 text-center">
        <div class="flex flex-col items-center gap-2">
          <Logo large />
          <p class="text-muted">Watch and listen together, in sync. Discord is the remote.</p>
        </div>
        {signInProblem.value && (
          <Alert>{signInProblem.value === "off" ? "Signing in isn't set up on this server." : "Couldn't sign in with Discord. Try again."}</Alert>
        )}
        {!sessionId ? (
          !account && others.length === 0 && <Alert>No room in this link. Use /join in Discord to get one.</Alert>
        ) : error && !error.canRetry ? (
          <Alert>{error.message}</Alert>
        ) : (
          <>
            {name && (
              <p class="text-muted">
                Joining as <strong class="font-semibold text-ink">{name}</strong>
              </p>
            )}
            {/* The click doubles as the user gesture browsers require before autoplaying video. */}
            <Button variant="primary" size="lg" class="w-full" onClick={() => joinRoom(sessionId, linkToken)} disabled={busy}>
              {busy ? (
                <>
                  <LoaderCircle class="size-5 animate-spin" /> Joining…
                </>
              ) : error ? (
                "Try again"
              ) : (
                <>
                  Join the room <ArrowRight class="size-5" />
                </>
              )}
            </Button>
            {error ? (
              <Alert>{error.message}</Alert>
            ) : (
              <p class="-mt-3 text-xs text-muted">Video and sound start when you join.</p>
            )}
          </>
        )}
        {showRooms && account ? (
          <SignedInRooms account={account} exclude={sessionId || undefined} disabled={busy} />
        ) : (
          showRooms && (others.length > 0 || offerSignIn) && <YourRooms rooms={others} offerSignIn={offerSignIn} disabled={busy} />
        )}
        {!showRooms && offerSignIn && !name && <SignInHint room={sessionId} />}
      </div>
    </main>
  );
}

/** Every room in the signed-in person's servers. */
function SignedInRooms({ account, exclude, disabled }: { account: string; exclude: string | undefined; disabled: boolean }) {
  return (
    <section class="w-full rounded-xl border border-line bg-surface p-4 text-left">
      <div class="flex items-center gap-2">
        <h2 class="text-xs font-semibold tracking-wider text-muted uppercase">Your rooms</h2>
        <span class="ml-auto truncate text-xs text-muted">{accountName(account)}</span>
        <Button variant="ghost" size="xs" class="-my-1 -mr-1.5" onClick={signOut}>
          Sign out
        </Button>
      </div>
      <div class="-mx-2 mt-2">
        <ServerRooms account={account} exclude={exclude} disabled={disabled} />
      </div>
    </section>
  );
}

function SignInButton({ room }: { room?: string }) {
  return (
    <Button variant="secondary" size="xs" class="-my-1" onClick={() => signIn(room)}>
      <LogIn class="size-3.5" /> Sign in
    </Button>
  );
}

/** Under a room's Join button: being named there without a /join link. */
function SignInHint({ room }: { room: string }) {
  return (
    <p class="-mt-2 flex items-center justify-center gap-2 text-xs text-muted">
      Joining as a guest. <SignInButton room={room} />
    </p>
  );
}

function YourRooms({ rooms, offerSignIn, disabled }: { rooms: SavedRoom[]; offerSignIn: boolean; disabled: boolean }) {
  return (
    <section class="w-full rounded-xl border border-line bg-surface p-4 text-left">
      <div class="flex items-center gap-2">
        <h2 class="text-xs font-semibold tracking-wider text-muted uppercase">Your rooms</h2>
        {offerSignIn && (
          <span class="ml-auto">
            <SignInButton />
          </span>
        )}
      </div>
      {rooms.length > 0 && (
        <ul class="-mx-2 mt-2 flex flex-col gap-0.5">
          {rooms.map((room) => (
            <RoomRow key={room.sessionId} room={room} disabled={disabled} />
          ))}
        </ul>
      )}
      <p class="mt-3 text-xs text-muted">
        {offerSignIn ? (
          <>
            Sign in to see every room in your servers, or use <code class="rounded bg-raised px-1 text-ink">/join</code> in a Discord channel.
          </>
        ) : (
          <>
            For another room, use <code class="rounded bg-raised px-1 text-ink">/join</code> in its Discord channel.
          </>
        )}
      </p>
    </section>
  );
}

function RoomRow({ room, disabled }: { room: SavedRoom; disabled: boolean }) {
  const info = tokenInfo(room.token);
  const channel = room.channelName ? `#${room.channelName}` : "Room";
  const details = [info.guildName, isLive(room.token) ? `as ${info.name}` : "as guest"].filter(Boolean);
  return (
    <li class="group relative flex items-center gap-1 rounded-lg pr-1 hover:bg-raised">
      <button
        type="button"
        class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left disabled:cursor-wait"
        disabled={disabled}
        onClick={() => openSavedRoom(room.sessionId)}
      >
        <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-raised text-muted group-hover:bg-surface">
          <Hash class="size-4" />
        </span>
        <span class="min-w-0">
          <span class="block truncate text-sm font-medium">{channel}</span>
          <span class="block truncate text-xs text-muted">{details.join(" · ")}</span>
        </span>
        {/* The forget button takes its place on hover; on touch screens it sits beside it. */}
        <span class="ml-auto shrink-0 pl-2 text-xs text-muted transition-opacity pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:opacity-0">
          {lastVisited(room.lastSeen)}
        </span>
      </button>
      <div class={ROW_ACTIONS}>
        <Button variant="ghost" size="sm" icon aria-label={`Forget ${channel}`} title="Forget this room" onClick={() => forgetRoom(room.sessionId)}>
          <X class="size-4" />
        </Button>
      </div>
    </li>
  );
}

function Alert({ children }: { children: string }) {
  return (
    <p role="alert" class="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-left text-sm text-danger">
      <CircleAlert class="mt-0.5 size-4 shrink-0" />
      {children}
    </p>
  );
}
