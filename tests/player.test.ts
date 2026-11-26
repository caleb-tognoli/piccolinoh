import type { Message, SendableChannels } from "discord.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { lineText, mergeGroup } from "../src/bot/lines.js";
import { startActionLog } from "../src/bot/log.js";
import { adoptPlayer, livePlayer, postPlayer } from "../src/bot/player.js";
import { applyControl } from "../src/watchtogether/control.js";
import { createSession, type Session } from "../src/watchtogether/session.js";
import { track } from "./helpers.js";

interface FakeMessage {
  id: string;
  guildId: string;
  channelId: string;
  channel: FakeChannel;
  content?: string;
  isPlayer: boolean;
  edit: Mock<(payload: { content?: string }) => Promise<FakeMessage>>;
  delete: Mock<() => Promise<FakeMessage>>;
}
interface FakeChannel {
  id: string;
  sent: FakeMessage[];
  /** Extra messages from other people, after everything sent. */
  chatter: number;
  isSendable: () => true;
  send: Mock<(payload: { content?: string }) => Promise<FakeMessage>>;
  messages: { fetch: Mock<(opts: { after: string; limit: number }) => Promise<unknown>> };
}

let nextId = 0;

function fakeChannel(guildId: string): FakeChannel {
  const channel: FakeChannel = {
    id: `c${++nextId}`,
    sent: [],
    chatter: 0,
    isSendable: () => true,
    send: vi.fn(async (payload) => {
      const message: FakeMessage = {
        id: String(++nextId),
        guildId,
        channelId: channel.id,
        channel,
        isPlayer: payload.content === undefined,
        ...(payload.content === undefined ? {} : { content: payload.content }),
        edit: vi.fn(async (p) => {
          if (p.content !== undefined) message.content = p.content;
          return message;
        }),
        delete: vi.fn(async () => {
          channel.sent.splice(channel.sent.indexOf(message), 1);
          return message;
        }),
      };
      channel.sent.push(message);
      return message;
    }),
    messages: {
      fetch: vi.fn(async ({ after, limit }) => {
        const newer = channel.sent.filter((m) => Number(m.id) > Number(after)).slice(0, limit);
        return { size: newer.length + channel.chatter, every: (f: (m: FakeMessage) => boolean) => newer.every(f) };
      }),
    },
  };
  return channel;
}

const asChannel = (c: FakeChannel) => c as unknown as SendableChannels;
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
/** What the channel shows, top to bottom: log lines by text, the player as "[player]". */
const transcript = (c: FakeChannel) => c.sent.map((m) => (m.isPlayer ? "[player]" : m.content));

let session: Session;
let channel: FakeChannel;
let guild = 0;

beforeEach(() => {
  // A fresh guild per test keeps the modules' per-guild state apart.
  session = createSession(`g${++guild}`);
  channel = fakeChannel(session.guildId);
});

afterEach(() => {
  clearTimeout(session.advanceTimer);
});

describe("player", () => {
  it("a change plus a re-post in the same tick is one post, no edit", async () => {
    await postPlayer(asChannel(channel), session);
    const first = channel.sent[0]!;

    applyControl(session, { kind: "enqueue", tracks: [track("a")] }, { silent: true });
    expect(await postPlayer(asChannel(channel), session)).toBe(true);

    expect(first.edit).not.toHaveBeenCalled();
    expect(first.delete).toHaveBeenCalledOnce();
    expect(transcript(channel)).toEqual(["[player]"]);
    expect(livePlayer(session.id)?.id).toBe(channel.sent[0]!.id);
  });

  it("waits for `before` so the player lands below a reply", async () => {
    let land!: () => void;
    const reply = new Promise<void>((r) => (land = r));
    const posted = postPlayer(asChannel(channel), session, reply);
    await flush();
    expect(channel.send).not.toHaveBeenCalled();
    land();
    expect(await posted).toBe(true);
  });

  it("session changes re-post instead of editing, and identical renders are skipped", async () => {
    applyControl(session, { kind: "enqueue", tracks: [track("a")] }, { silent: true });
    await postPlayer(asChannel(channel), session);
    const player = channel.sent[0]!;

    applyControl(session, { kind: "pause" }, { silent: true });
    await flush();
    expect(player.delete).toHaveBeenCalledOnce();
    expect(transcript(channel)).toEqual(["[player]"]);

    applyControl(session, { kind: "seek", toSec: 5 }, { silent: true });
    applyControl(session, { kind: "seek", toSec: 5 }, { silent: true });
    await flush();
    applyControl(session, { kind: "enqueue", tracks: [track("b")] }, { silent: true }); // not on the player
    await flush();
    expect(channel.send).toHaveBeenCalledTimes(3);
    expect(channel.sent.flatMap((m) => m.edit.mock.calls)).toEqual([]);
  });

  it("edits in place where it can't post, and drops a player it can't edit either", async () => {
    applyControl(session, { kind: "enqueue", tracks: [track("a")] }, { silent: true });
    await postPlayer(asChannel(channel), session);
    const player = channel.sent[0]!;

    channel.send.mockRejectedValueOnce(new Error("Missing Permissions"));
    applyControl(session, { kind: "pause" }, { silent: true });
    await flush();
    expect(player.edit).toHaveBeenCalledOnce();
    expect(livePlayer(session.id)?.id).toBe(player.id);

    channel.send.mockRejectedValueOnce(new Error("Missing Permissions"));
    player.edit.mockRejectedValueOnce(new Error("Unknown Message"));
    applyControl(session, { kind: "play" }, { silent: true });
    await flush();
    expect(livePlayer(session.id)).toBeUndefined();
  });

  it("adopting a fresh render leaves it be; adopting an old player re-posts it", async () => {
    const fresh = await channel.send({});
    adoptPlayer(fresh as unknown as Message, session);
    await flush();
    expect(livePlayer(session.id)?.id).toBe(fresh.id);
    expect(channel.send).toHaveBeenCalledOnce();

    const old = await channel.send({});
    adoptPlayer(old as unknown as Message, session, false);
    await flush();
    expect(old.delete).toHaveBeenCalledOnce();
    expect(livePlayer(session.id)?.id).toBe(channel.sent.at(-1)!.id);
    expect(old.edit).not.toHaveBeenCalled();
  });
});

describe("action log", () => {
  let stop: () => void;
  beforeAll(() => {
    stop = startActionLog();
  });
  afterAll(() => stop());

  async function withPlayer() {
    applyControl(session, { kind: "enqueue", tracks: ["a", "b", "c", "d"].map((id) => track(id)) }, { silent: true });
    await postPlayer(asChannel(channel), session);
  }
  const queue = (id: string, by?: string) =>
    applyControl(session, { kind: "enqueue", tracks: [track(id)] }, by ? { by } : {});

  it("posts a line above the player and moves the player below it", async () => {
    await withPlayer();
    queue("e", "Bob");
    await flush();
    expect(transcript(channel)).toEqual(["-# Bob queued **title e** (#4)", "[player]"]);
  });

  it("skips silent actions and logs nothing without a player", async () => {
    queue("a", "Bob");
    await flush();
    expect(channel.send).not.toHaveBeenCalled();

    await postPlayer(asChannel(channel), session);
    applyControl(session, { kind: "enqueue", tracks: [track("b")] }, { by: "Bob", silent: true });
    await flush();
    expect(transcript(channel)).toEqual(["[player]"]);
  });

  it("logs passing actions too, and never edits the player", async () => {
    await withPlayer();
    applyControl(session, { kind: "pause" }, { by: "Bob" });
    applyControl(session, { kind: "skip" }, { by: "Ana", silent: true });
    applyControl(session, { kind: "reorder", from: 1, to: 0 }, { by: "Ana" });
    await flush();
    expect(transcript(channel)).toEqual(["-# Bob paused", "-# Ana moved **title d** to #1", "[player]"]);
    expect(channel.sent.at(-1)!.edit).not.toHaveBeenCalled();
  });

  it("merges the same person's repeats into the line above the player, re-posting it", async () => {
    await withPlayer();
    queue("e", "Bob");
    await flush();
    const first = channel.sent.find((m) => m.content === "-# Bob queued **title e** (#4)")!;
    queue("f", "Bob");
    await flush();
    applyControl(session, { kind: "clear" }, { by: "Bob" });
    await flush();
    expect(transcript(channel)).toEqual(["-# Bob queued **title e**, **title f**", "-# Bob cleared 5 tracks", "[player]"]);
    // Never edited, so Discord shows no "(edited)"; the old line is gone instead.
    expect(first.edit).not.toHaveBeenCalled();
    expect(first.delete).toHaveBeenCalledOnce();
  });

  it("starts a new line for another person or once chat came in between", async () => {
    await withPlayer();
    queue("e", "Bob");
    await flush();
    queue("f", "Ana");
    await flush();
    await channel.send({ content: "hi" });
    queue("g", "Ana");
    await flush();
    expect(transcript(channel)).toEqual([
      "-# Bob queued **title e** (#4)",
      "-# Ana queued **title f** (#5)",
      "hi",
      "-# Ana queued **title g** (#6)",
      "[player]",
    ]);
  });

  it("anonymous and automatic actions never merge", async () => {
    await withPlayer();
    queue("e");
    await flush();
    queue("f");
    await flush();
    expect(transcript(channel)).toEqual(["-# Queued **title e** (#4)", "-# Queued **title f** (#5)", "[player]"]);
  });
});

describe("merge rules", () => {
  it("collapses one person's seeks in a track into the latest spot", () => {
    expect(mergeGroup({ kind: "seek", title: "x", toSec: 5, by: "B" })).toBe(
      mergeGroup({ kind: "seek", title: "x", toSec: 10, by: "B" }),
    );
    expect(lineText({ kind: "seek", title: "x", toSec: 83, by: "Bob" }, [])).toBe("-# Bob jumped to 1:23 in **x**");
  });

  it("groups by kind, with reorders per track and playlists never", () => {
    expect(mergeGroup({ kind: "pause", by: "B" })).toBe(mergeGroup({ kind: "play", by: "B" }));
    expect(mergeGroup({ kind: "reorder", title: "x", to: 1, by: "B" })).not.toBe(
      mergeGroup({ kind: "reorder", title: "y", to: 1, by: "B" }),
    );
    expect(mergeGroup({ kind: "enqueue", title: "Mix", count: 3, by: "B" })).toBeUndefined();
    expect(mergeGroup({ kind: "skip", title: "x" })).toBeUndefined();
  });

  it("stacks titles, capped", () => {
    const titles = ["a", "b", "c", "d", "e", "f"];
    expect(lineText({ kind: "skip", title: "f", by: "Bob" }, titles)).toBe(
      "-# Bob skipped **a**, **b**, **c**, **d** +2 more",
    );
    expect(lineText({ kind: "reorder", title: "x", to: 1, by: "Bob" }, [])).toBe("-# Bob moved **x** to #1");
  });
});
