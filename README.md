# piccolinoh

A watch-together website for YouTube, SoundCloud and Vimeo, controlled by a
Discord bot.

Everyone in the room opens the site, which runs each source's official embedded
player in their browser. A small server owns the shared timeline (what's playing, where,
paused or not) and keeps every player in sync over a WebSocket. The Discord bot
is the remote control: it finds videos and manages the queue.

## How it fits together

```
Discord ──slash commands──▶ bot ──applyControl──▶ session (per channel) ──WebSocket──▶ browsers
                             │                                            (YouTube / SoundCloud / Vimeo player)
                             └──▶ YouTube (youtubei.js), SoundCloud and Vimeo pages, Spotify API (finding tracks)
```

Everything runs in one Node process (`src/main.ts`).

- `src/watchtogether/` — the shared session: timeline math (`timeline.ts`),
  control actions (`control.ts`), WebSocket protocol (`ws.ts`, `protocol.ts`),
  HTTP server that also serves the built site (`server.ts`).
- `src/bot/` — the Discord bot: slash commands (`commands.ts`), button clicks
  (`buttons.ts`), video lookup (`resolver.ts`, `youtube.ts`, `soundcloud.ts`,
  `vimeo.ts`, `spotify.ts`),
  message rendering (`views.ts`) and the live player message (`player.ts`).
- `src/joinToken.ts` — signed tokens in `/join` links so browsers show your
  Discord name.
- `web/` — the site (Vite + Preact).
- `tests/` — Vitest suites.

Each text channel (or thread) the bot is used in has its own room, with its
own queue, player message and action log, so groups in one server can watch
different things; playlists and stats are shared by the whole server. Rooms
are kept in a SQLite file (`src/db.ts`, `src/watchtogether/store.ts`, Node's
built-in `node:sqlite`) at `$DATA_DIR/piccolinoh.db`. A room's id never
changes, so `/join` links keep working across restarts, and its queue, history
and autoplay setting come back with it; whatever was playing comes back paused
where it was. Changes are written about a second after they happen and
everything is saved on shutdown.

Renaming a channel renames its room (the site shows `#channel` in its header
and tab title). Deleting a channel or thread closes its room; its plays stay in
the server's stats. Removing the bot from a server deletes all of that
server's rooms, its play log and its playlists.

A room nobody is watching pauses itself: once a track has played for 5 s with
no browser on the site, it's paused (`-# paused · nobody's watching`), and it
resumes when someone opens the site again, unless someone touched playback in
the meantime (`src/watchtogether/idle.ts`). So the queue isn't used up while
nobody watches.

The same file keeps a **play log** for stats (`src/watchtogether/plays.ts`):
one row per track that played in a room, with who added it, how long it
actually played (paused time doesn't count), how it ended (finished, skipped,
auto-skipped, or interrupted by a crash), who skipped it and the playlist it
was queued from, plus which named
people had the room open while it played. People are recorded by Discord user
id, which `/join` links now carry; anonymous guests aren't recorded.
`/privacy count_me:False` leaves someone out of a server's log from then on;
what was already recorded about them stays.

`/stats` and the site's Stats card read it (`src/watchtogether/stats.ts`), per
server across all its rooms, over the last 7, 30 or 365 days or all time. A
play counts once it played 30 seconds or finished; the track playing now
counts once it ends. The site gets names, never Discord ids: the bot looks
them up in the server's members.

`/wrapped` reads it by calendar month, quarter or year instead
(`src/watchtogether/wrapped.ts`), for one channel's room or the whole server,
in the server's time zone (`/settings`, else `STATS_TIMEZONE`): the same counts and top lists, plus the longest
listening session (no break over 15 minutes), the busiest day, the peak hour,
the first song, the most skipped and most replayed tracks, and the DJ whose
picks finish most (10 or more ended). It says when a period is still running,
or when the log started partway through it. Its link (`#wrapped/<signed
token>`, good for 90 days, `src/wrappedLink.ts`) opens a story on the site,
fed by `POST /api/wrapped`; a browser that joined a room in that server also
sends its saved join token there and gets its own cards.

`/relive <session>` and the site's Past sessions card (under the queue) replay a past listening
session (`src/watchtogether/pastSessions.ts`): a run of plays anywhere in the
server with no break of 4 hours or more, with at least 3 tracks that played,
once it's over. Its tracks replace the queue in their original order and the
first starts right away (what was playing counts as skipped by whoever did
it); each keeps its original adder and how it went then (when it played, who
was there, who skipped it after how long), shown under Now playing and on its
queue row. Tracks that couldn't play then are left out. Undo (the toast on the
site, the button on the `/relive` reply) puts back what was playing, where it
was, and the old queue, for 2 minutes. Replayed plays are marked in the log:
they count as plays and listening, but not toward their adder's picks in
`/stats` and `/wrapped`. When a session started on this day a year ago, the
site shows a banner over the queue (hidden for the day in that browser with ✕).

## Finding videos

Lookups use [youtubei.js](https://github.com/LuanRT/YouTube.js), a client for
YouTube's internal API (no API key, no quota, metadata only). `/play <query>`
accepts:

- a YouTube video or Shorts link (a `watch?v=…&list=…` link queues just the
  video);
- a YouTube playlist link — up to 200 videos;
- free text — the first of the top 3 search results that allows embedding;
- a Spotify **track** or **album** link (needs `SPOTIFY_CLIENT_ID` /
  `SPOTIFY_CLIENT_SECRET`). Each track is matched by searching
  `<artist> <title>` on YouTube Music (songs), then regular YouTube, preferring
  an upload within 5 s of Spotify's length. Spotify playlists can't be read
  with Client Credentials, so they are rejected with a hint;
- a SoundCloud **track** link (`soundcloud.com/<artist>/<track>`, or an
  `on.soundcloud.com` short link), read from the track's public page (no key).
  Private tracks and SoundCloud Go+ tracks (which only play a 30 s preview
  outside SoundCloud) are refused;
- a SoundCloud **set** link (`/sets/…`) — up to 200 tracks. A set page only
  describes its first few tracks in full; the rest are looked up through
  SoundCloud's public oEmbed, which has no length, so they're queued with
  their length unknown (shown as –:––). The first browser that plays one
  reports its length to the room (and the room's playlists and play log keep
  it); until then the room doesn't advance past it on its own;
- a Vimeo **video** link (`vimeo.com/<id>`, unlisted `vimeo.com/<id>/<hash>`,
  `player.vimeo.com/video/<id>?h=…`, or inside a channel, group or showcase,
  with `#t=1m30s`), from Vimeo's public oEmbed (no key);
- a Vimeo **showcase** link (`vimeo.com/showcase/<id>`) — up to 500 videos,
  through Vimeo's API, so only with `VIMEO_TOKEN` (a personal access token
  with the public scope).

SoundCloud and Vimeo tracks have ids of their own in the queue, playlists and
play log (`sc:<track id>`, `vimeo:<id>` or `vimeo:<id>:<hash>`); a YouTube id
is bare. Their stills and page links are kept in the `media` table
(`src/watchtogether/media.ts`) and served to the site from
`/media/<id>/thumb` and `/media/<id>/open`. On the site each source has its own
player (`web/src/players/`) behind one interface, so the sync loop in
`web/src/player.ts` doesn't care which plays. SoundCloud's widget can't change
speed, and Vimeo's only for some owners, so for those small drift is fixed by
seeking rather than by playing a little fast or slow.

`/thisis <artist> [count]` is a "This Is"-style list built from YouTube Music
rather than Spotify (Spotify blocks Client Credentials apps from its own
playlists and from artist top tracks). It finds the artist, then queues up to
`count` songs (default 50, max 100): the top 3 most-played tracks of their two
newest releases from this or last year, followed by the artist page's
"Top songs" list (ranked by current plays, so new hits sit next to classics),
with each song listed once.

`/throwback [count] [before]` digs into the play log (`src/watchtogether/stats.ts`)
for songs this server loved: played (30 s or more, or to the end) on at least 3
different days, skipped at most a quarter of the times they finished or were
skipped, and not played anywhere in the server for 30 days. It queues up to
`count` of them (default 50, max 100), drawn at random with songs played on
more days likelier, leaving out what's already queued or playing and songs
whose latest play failed to embed. `before` (`2026`, `2026-03` or `2026-03-15`,
UTC) only counts plays before that date, for what the server loved back then.

If a queued video still refuses to embed, browsers report it and the bot skips it
once most of the room has.

## Commands

| Command | |
| --- | --- |
| `/join` | Your personal (ephemeral) link to the site |
| `/play <query>` | Queue videos |
| `/playnext <query>` | Queue videos at the front of the queue |
| `/thisis <artist> [count]` | Queue an artist's newest and most popular songs |
| `/throwback [count] [before]` | Queue songs this server loved but hasn't played in a while (see below) |
| `/pause`, `/resume`, `/skip` | Transport controls |
| `/seek <time>` | Jump to `1:23` or `83`, or `+30` / `-10` from here |
| `/np` | Bring the player to the bottom of this channel |
| `/queue` | The queue, paged, with play-next / up / down / remove buttons per track (ephemeral) |
| `/history` | Recently played, with a button to queue each again (ephemeral) |
| `/remove <position>`, `/move <from> <to>`, `/shuffle`, `/clear` | Edit the queue |
| `/replay` | Queue the current video again |
| `/autoplay <enabled>` | When off, playback stops after each video |
| `/playlist …` | The server's playlists (see below) |
| `/privacy <count_me>` | Whether your listening and picks count in this server's stats (ephemeral) |
| `/stats [member] [period]` | The server's top tracks, artists, DJs and listeners (public), or one person's (ephemeral), with period buttons |
| `/relive <session>` | Replay a past listening session of the server, replacing the queue; `session` autocompletes (see above) |
| `/settings [timezone] [dj_role] [guests]` | This server's settings (see below); changing them takes Manage Server |
| `/wrapped [period] [server]` | This channel's month, quarter or year in music (the whole server's with `server:True`), posted with a link to the story on the site; `period` autocompletes, default this month so far |

Queued tracks show who added them, in Discord and on the site.

### Server settings

`/settings` (offered to people with Manage Server; also in the site's command
box) keeps three things per server (`src/watchtogether/settings.ts`), and with
nothing filled in shows them:

- **timezone**: where stats and Wrapped start their days, months and hours
  (autocompletes; `default` goes back to `STATS_TIMEZONE`). A Wrapped link keeps
  the zone it was made with.
- **dj_role**: with a role set, skipping or removing or moving other people's
  tracks, seeking, clearing, shuffling, replaying past sessions, "play now" and
  autoplay are for that role and people with Manage Server
  (`src/watchtogether/rights.ts`). Anyone may still add, pause and resume, skip
  past a sponsor read, and skip, remove or move their own tracks. The site hides
  what someone may not do; Discord answers "Only DJs can … here." A deleted role
  is dropped.
- **guests**: whether site visitors without a Discord sign-in or join link may
  use the controls (the default) or only watch.

A change is posted in the channel like any other action.

## Playlists

Each server keeps its own playlists (`src/watchtogether/playlists.ts`,
`src/bot/playlists.ts`): named, frozen lists of videos that anyone in the
server can queue or edit. Names are unique per server ignoring case (up to 50
characters), and autocomplete in every subcommand.

| Command | |
| --- | --- |
| `/playlist play <name> [next] [shuffle]` | Queue a playlist |
| `/playlist add <name> <query>` | Add anything `/play` accepts (a YouTube playlist or Spotify album is copied once) |
| `/playlist save <name> [what]` | Add what's playing and/or the queue |
| `/playlist show <name>` | The playlist, paged, with queue all / play next / delete, and queue / up / down / remove per track (ephemeral) |
| `/playlist list` | Every playlist with its length (ephemeral) |
| `/playlist rename <name> <new_name>`, `/playlist delete <name>` | |

- `add` and `save` make the playlist if it's new. Videos already in it are
  skipped; a playlist holds up to 500 tracks (what doesn't fit is left out)
  and a server up to 100 playlists.
- Tracks are stored as they were found (id, title, channel, length), so
  queueing is instant and never looks anything up again.
- Each track remembers who added it, and the playlist who made it, whatever
  their `/privacy` setting: that's attribution, not stats.
- Queued tracks are credited to whoever queued the playlist and carry its name
  (as it was then), shown as a badge in the site's queue and kept in the play
  log as `playlist_id` (cleared if the playlist is deleted).
- Editing replies privately. Queueing posts the usual log line; deleting asks
  first, then posts `-# Caleb deleted playlist **Chill** (24 tracks)`. A
  track removed in `/playlist show` can be put back for 30 s.
- The site has all of it too (see below).

The bot keeps one **player** message per room, always at the bottom of its
channel: what's playing (who added it on a small line under the artist), its
length with a live "ends in 2 minutes" countdown (a still progress bar while
paused), and Pause/Resume, Skip and Join buttons. Above it runs the **action
log**, one small line per thing that happened:

- a command's reply is its line (`-# Queued **Song** (#3)`, under Discord's
  "Caleb used /play"); errors are only shown to whoever ran it;
- button clicks and site actions post `-# Caleb skipped **Song**`, and quick
  repeats by the same person merge into that line instead of adding one
  (`-# Caleb queued **A**, **B**`; re-posted, never edited). Ordinary track
  changes only update the player.

The player is never edited: whenever what it shows changes, it's re-posted
at the bottom and the old one deleted, so Discord doesn't mark it "(edited)".
Its countdown is a Discord timestamp that ticks by itself. `/np` moves it down
by hand. When nothing is left it collapses to a one-line idle state.

The bot needs View Channel, Send Messages and Read Message History in the
channels it's used in; without Send Messages the player is posted as a
follow-up to each command instead.

The site itself offers play/pause, skip, seek and removing queue items, and its
"Autoplay off" pill turns autoplay back on.

People who opened the site with their `/join` link (so it knows their Discord
id) can also add tracks and use playlists there; guests with just the room's
address can only look at playlists. Requests and replies go over the same
WebSocket (`src/watchtogether/playlistApi.ts`), and every browser in the room
is sent playlist changes as they happen, wherever they were made.

- **Search and command box** in the middle of the screen, opened from the
  header's "Search or /command", `/` (commands) or Ctrl+K (search), and from a
  playlist's "+ Add songs" (adding there). Results show as you type (from 3
  characters, after a 0.6 s pause; Enter searches at once and, once results
  show, adds the top one), with
  queue, play next and save to playlist on each. A YouTube video, SoundCloud
  track or Vimeo video link shows it right away. YouTube playlist, SoundCloud
  set, Vimeo showcase and Spotify links are only named
  until you add them, then looked up one at a time. Lookups use the same code as `/play` (handed to the server
  in `src/main.ts`, see `src/watchtogether/lookups.ts`), and each person gets
  25 searches or link lookups a minute. A picked search result is checked for
  embedding before it's added.
- **Playlists** card under the room: the list (queue one, or make a new one),
  and a playlist opened in place: click its name to rename it, queue it, delete
  it (confirmed, then logged in Discord), and per track queue, drag to reorder
  and remove with undo.
- **Queue button** wherever something can be added: "+ Queue" with an arrow for
  Next and (for playlists and albums) Shuffled; "+ Add" in a playlist. Row
  actions in the queue and playlists show on hover (always on touch screens).
- **⋯ More** on what's playing, each queue item, recently played and playlist
  tracks (and on right-clicking them): **Save to playlist**, **Open on
  YouTube** (or SoundCloud, or Vimeo) and **Copy link** (what's playing opens and copies at the current
  time). Save to playlist, also on the whole queue and on search results, is a
  picker with recently used playlists first, ticks on those already holding the
  video, and "New playlist…". Guests get Open and Copy only.
- **⋯ More on the queue** (named people): **Shuffle queue** and **Clear queue**,
  each with an Undo toast (30 s; a clear comes back ahead of anything queued
  since, a shuffle's old order comes back for the tracks still queued).
- **Filter** field on the queue (including what played and what's playing)
  and on an open playlist: title or channel, ignoring case and accents, with
  "N of M"; dragging is off while filtering. Esc or × clears it.
- **Start estimates** on each queued track ("in 14 min"), as in `/queue`; left
  out while paused or with autoplay off.
- **Commands** in the box, Discord-style: a leading `/` lists the bot's
  commands (`/play`, `/playnext`, `/thisis`, `/throwback`, `/pause`, `/resume`,
  `/skip`, `/seek`, `/replay`, `/remove`, `/move`, `/clear`, `/shuffle`,
  `/autoplay`, `/privacy`, `/playlist play|add|save`); a picked one shows a
  field per option (Tab between them, Enter runs it). They're defined once in
  `src/bot/commandSpecs.ts`, which Discord's slash commands are built from too,
  and run on the server through `src/bot/siteCommands.ts`. Guests get
  `/pause`, `/resume`, `/skip`, `/seek`, `/remove` and `/move`.
- An empty room's stage opens the search box for named people.

**Signing in with Discord** (optional, see Setup) names you on the site
without a `/join` link. The start page's "Sign in" goes through
Discord's sign-in (only the `identify` scope) and comes back signed in for 30
days. A signed account token (`src/accountToken.ts`) is kept in the browser
and sent in the WebSocket hello and in POST bodies, never in a URL; the server
keeps nothing. The start page then lists every room in the servers you share
with the bot whose channel you can see, grouped by server, with what's
playing and how many are watching, playing rooms first, refreshed every 15 s
(`POST /api/rooms`, `src/watchtogether/roomsApi.ts`). Any room link joins you
by your nickname in that server, once the bot has checked you're in it and can
see the channel (`src/bot/members.ts`, a minute's cache); otherwise you're a
guest there. A `/join` link still wins when it works. Sign out forgets the
sign-in and the names this browser kept for each room.

## Setup

Requires Node.js 22.13+ (for `node:sqlite`) and a Discord application with a bot user (Docker optional).

```bash
corepack pnpm install
cp .env.example .env   # fill DISCORD_TOKEN, JOIN_TOKEN_SECRET
```

Slash commands are registered globally, so the bot works in every server it's
invited to, with a room per text channel. Set `DISCORD_GUILD_ID` to register them in
one server only, where changes show up instantly instead of after up to an
hour. Switching back to global removes those server-only commands.

To let people sign in on the site with Discord, set `DISCORD_CLIENT_SECRET`
(the application's OAuth2 client secret) and add
`<PUBLIC_BASE_URL>/auth/discord/callback` as a redirect in the application's
OAuth2 settings. The client id is the bot's application id
(`DISCORD_CLIENT_ID` overrides it). Without the secret the sign-in button
doesn't show.

### Run with Docker

```bash
docker compose up --build
```

Serves the site, WebSocket and bot on port `3000`. `/health` answers 503 while
the Discord connection is down, which Compose shows as unhealthy. If Discord
stays down for 5 minutes while no browser is connected, the process exits and
`restart: unless-stopped` brings it back. Rooms are kept in `./data` on the
host, mounted at `/app/data`.

### Local development

```bash
corepack pnpm dev            # bot + server on :3000
corepack pnpm dev:web        # Vite on :5173, proxies /ws to :3000
```

Open the link from `/join`, replacing the host with `localhost:5173`.

## Scripts

- `corepack pnpm typecheck` — server, tests and web
- `corepack pnpm test` — Vitest
- `corepack pnpm build` / `build:web` — production builds; `start` runs them
