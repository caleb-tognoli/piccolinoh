// Joining, leaving and switching rooms. Links look like `/#<sessionId>&t=<joinToken>`
// (see /join in the bot); once joined, the token moves to localStorage and the
// address bar keeps only `#<sessionId>`.
import { signal } from "@preact/signals";
import { accountToken } from "./account";
import { pickToken } from "./lib/rooms";
import { wrappedToken } from "./lib/wrapped";
import { connect, startClockSync, type WSClient } from "./net";
import { attachPlaylists, resetPlaylists } from "./playlists";
import { attachRights, resetRights } from "./rights";
import { forgetRoom, rememberRoom, savedToken } from "./savedRooms";
import { joinError, presence, selfId, serverOffset, session, wsClient } from "./store";

const STATE_TIMEOUT_MS = 10_000;
const GONE_MESSAGE = "This room no longer exists. Use /join in Discord to get a new link.";

export function parseHash(hash: string): { sessionId: string; linkToken?: string } {
  const [sessionId = "", ...params] = hash.slice(1).trim().split("&");
  const linkToken = params.find((p) => p.startsWith("t="))?.slice(2);
  return linkToken ? { sessionId, linkToken } : { sessionId };
}

/** The address bar's hash; the join screen follows it. */
export const linkHash = signal(location.hash);
/** The room being joined or shown, if any. */
export const joining = signal(false);

let current: { sessionId: string; client: WSClient; stop: () => void } | null = null;

/** The token a join of this room would use: the link's, unless it ran out and a saved one hasn't. */
export function tokenFor(sessionId: string, linkToken: string | undefined): string | undefined {
  return pickToken(linkToken, savedToken(sessionId));
}

/** Drops the token from the address bar so a copied URL doesn't carry it. Fires no hashchange. */
function stripHashToken(): void {
  const [sessionId = "", ...params] = location.hash.slice(1).trim().split("&");
  const rest = params.filter((p) => !p.startsWith("t="));
  history.replaceState(history.state, "", `#${[sessionId, ...rest].join("&")}`);
  linkHash.value = location.hash;
}

/** Closes the room's connection and clears what it showed. */
function disconnect(): void {
  if (!current) return;
  current.stop();
  current.client.close();
  current = null;
  wsClient.value = null;
  session.value = null;
  presence.value = [];
  selfId.value = null;
  resetPlaylists();
  resetRights();
  joining.value = false;
}

/** Back to the join screen with an explanation. */
function leave(message: string, canRetry: boolean): void {
  disconnect();
  joinError.value = { message, canRetry };
}

/** Joins a room; must follow a user gesture the first time, so the video can autoplay. */
export function joinRoom(sessionId: string, linkToken?: string): void {
  disconnect();
  joining.value = true;
  joinError.value = null;

  let token = tokenFor(sessionId, linkToken);
  const client = connect(
    `${location.protocol.replace("http", "ws")}//${location.host}/ws`,
    () => {
      // A sign-in names this browser where no join token does (the server checks it can see the room).
      const account = accountToken.value;
      client.send({ type: "hello", sessionId, ...(token ? { joinToken: token } : {}), ...(account ? { accountToken: account } : {}) });
    },
    () => {
      forgetRoom(sessionId);
      leave(GONE_MESSAGE, false);
    },
  );
  const timeout = window.setTimeout(() => {
    if (current?.client !== client) return;
    leave("The server didn't respond. Check your connection and try again.", true);
  }, STATE_TIMEOUT_MS);
  const stopClockSync = startClockSync(client);
  current = {
    sessionId,
    client,
    stop: () => {
      window.clearTimeout(timeout);
      stopClockSync();
    },
  };

  let channelName: string | undefined;
  client.on("state", (msg) => {
    window.clearTimeout(timeout);
    if (serverOffset.value === 0) serverOffset.value = msg.serverMs - performance.now();
    session.value = msg.session;
    joining.value = false;
    // Every pause and seek sends state; only a renamed channel is news.
    if (msg.session.channelName && msg.session.channelName !== channelName) {
      channelName = msg.session.channelName;
      rememberRoom({ sessionId, channelName });
    }
  });
  client.on("welcome", (msg) => {
    selfId.value = msg.clientId;
    // A guest gets no token: whatever this browser held for the room didn't work.
    token = msg.joinToken;
    rememberRoom({ sessionId, token: msg.joinToken });
    stripHashToken();
  });
  client.on("joinToken", (msg) => {
    token = msg.joinToken;
    rememberRoom({ sessionId, token: msg.joinToken });
  });
  client.on("presence", (msg) => {
    presence.value = msg.members;
  });

  attachPlaylists(client);
  attachRights(client);
  wsClient.value = client;
}

/** Joins a room from the start page's list, updating the address bar to match. */
export function openSavedRoom(sessionId: string): void {
  history.pushState(history.state, "", `#${sessionId}`);
  linkHash.value = location.hash;
  joinRoom(sessionId);
}

// Pasting another room's link (or going back/forward between rooms) only
// changes the hash. In a room, switch straight to the new one: the click that
// first joined still counts for autoplay. On the join screen, just show it.
window.addEventListener("hashchange", () => {
  linkHash.value = location.hash;
  // A Wrapped link replaces the room on screen.
  if (wrappedToken(location.hash)) {
    if (current) disconnect();
    return;
  }
  const { sessionId, linkToken } = parseHash(location.hash);
  if (current) {
    if (sessionId === current.sessionId) return; // only the token changed
    if (sessionId) joinRoom(sessionId, linkToken);
    else disconnect();
    return;
  }
  joinError.value = null;
});
