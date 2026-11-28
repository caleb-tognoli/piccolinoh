// Signing in with Discord. The server's sign-in sends the browser back to
// `/#<room>&a=<account token>`; this module takes the token out of the address
// bar before anything else reads it and keeps it in localStorage. The token
// names this person in any room they can see, so the start page lists those
// rooms and a plain room link joins them by name.
import { signal } from "@preact/signals";
import { isLive, tokenInfo } from "./lib/rooms";
import { forgetTokens } from "./savedRooms";

const KEY = "piccolinoh:account";

function read(): string | undefined {
  try {
    const token = localStorage.getItem(KEY) ?? undefined;
    return isLive(token) ? token : undefined;
  } catch {
    return undefined; // storage blocked
  }
}

function write(token: string | undefined): void {
  accountToken.value = token;
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch {
    // signed in for this tab only
  }
}

/** This browser's sign-in, while it lasts. */
export const accountToken = signal<string | undefined>(read());
/** Whether the server offers signing in. */
export const signInEnabled = signal(false);
/** How the latest sign-in went, when it didn't. */
export const signInProblem = signal<"failed" | "off" | null>(null);

/** The name the sign-in carries (rooms use the server nickname instead). */
export function accountName(token = accountToken.value): string | undefined {
  return tokenInfo(token).name;
}

// Back from Discord: keep the token, drop it (and the outcome) from the address bar.
{
  const [room = "", ...params] = location.hash.slice(1).split("&");
  const token = params.find((p) => p.startsWith("a="))?.slice(2);
  const outcome = params.find((p) => p.startsWith("signin="))?.slice(7);
  if (token && isLive(token)) write(token);
  if (outcome === "failed" || outcome === "off") signInProblem.value = outcome;
  if (token !== undefined || outcome !== undefined) {
    const rest = params.filter((p) => !p.startsWith("a=") && !p.startsWith("signin="));
    history.replaceState(history.state, "", `${location.pathname}${location.search}${room || rest.length ? `#${[room, ...rest].join("&")}` : ""}`);
  }
}

window.addEventListener("storage", (ev) => {
  if (ev.key === KEY) accountToken.value = read();
});

void fetch("/api/signin")
  .then((res) => (res.ok ? (res.json() as Promise<{ enabled?: unknown }>) : null))
  .then((body) => {
    signInEnabled.value = body?.enabled === true;
  })
  .catch(() => {});

/** Off to Discord; it comes back to `room`, if given. */
export function signIn(room?: string): void {
  signInProblem.value = null;
  location.assign(`/auth/discord${room ? `?r=${encodeURIComponent(room)}` : ""}`);
}

/** Forgets the sign-in, and the names this browser kept for each room with it. */
export function signOut(): void {
  write(undefined);
  forgetTokens();
}

/** The server turned the token down (expired or signed with an old secret). */
export function dropAccount(): void {
  write(undefined);
}
