// @vitest-environment node
// What a private channel says about itself, and to whom: the unread state of a channel, the read marker, a mention and
// the two event streams. Run for each of the five people the cast describes (private-channels-cast.ts) over the real routes
// and the real access rule, with an in-memory database (fake-chat-db.ts). Whoever may not read the channel has no
// unread state for it, moves no marker in it, is told of no mention in it and hears none of its events.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "@/lib/realtime/bus";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeChatDb } = await import("./fake-chat-db");
  return { db: createFakeChatDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/rbac", () => ({
  getServerMember: async (userId: string, serverId: string) =>
    db.members.find((m) => m.userId === userId && m.serverId === serverId) ?? null,
  canPost: async () => true,
}));

import { GET as UNREAD } from "@/app/api/servers/[id]/unread/route";
import { POST as READ } from "@/app/api/servers/[id]/channels/[channelId]/read/route";
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";
import { GET as USER_STREAM } from "@/app/api/me/stream/route";
import { announceMentions } from "@/lib/mentions-server";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast, type Person } from "./private-channels-cast";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const as = (userId: string | null) => {
  session.userId = userId;
};
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const decoder = new TextDecoder();
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
const aborts: AbortController[] = [];

/** Someone who is in the server and writes: the owner, or the moderator when the owner is the one being written about. */
const writerFor = (person: Person) => (person === "owner" ? cast.moderator : cast.owner);

async function send(userId: string, content: string, channel: string) {
  as(userId);
  const res = await SEND(
    new NextRequest("http://localhost/api", json({ clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1 })),
    ctx({ id: SERVER, channelId: channel }),
  );
  return { status: res.status, body: await res.json() };
}

/** The server's stream as one person. `frames()` resolves, once a public marker event has come through behind everything sent so far, with the event names heard. */
async function openServerStream(userId: string) {
  as(userId);
  const abort = new AbortController();
  aborts.push(abort);
  const res = await STREAM(new NextRequest("http://localhost/api/servers/s1/stream", { signal: abort.signal }), ctx({ id: SERVER }));
  if (!res.body) return { status: res.status, frames: async () => [] as string[] };
  const reader = res.body.getReader();
  await reader.read(); // retry and connected
  return {
    status: res.status,
    frames: async () => {
      publish(SERVER, {
        type: "channel.created",
        channel: { id: "marker", name: "marker", position: 99, topic: null, isPrivate: false, serverId: SERVER, createdAt: new Date().toISOString() },
        audience: null,
      });
      const heard: string[] = [];
      for (;;) {
        const chunk = decoder.decode((await reader.read()).value);
        const names = [...chunk.matchAll(/^event: (.+)$/gm)].map((m) => m[1]);
        if (chunk.includes('"id":"marker"')) return heard;
        heard.push(...names);
      }
    },
  };
}

/** A person's own stream, which carries mention notices; `notices()` is what has arrived. */
async function openUserStream(userId: string) {
  as(userId);
  const abort = new AbortController();
  aborts.push(abort);
  const res = await USER_STREAM(new NextRequest("http://localhost/api/me/stream", { signal: abort.signal }));
  const reader = res.body!.getReader();
  await reader.read();
  let received = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      received += decoder.decode(value);
    }
  })().catch(() => {});
  return () =>
    received
      .split("\n\n")
      .filter((frame) => frame.startsWith("event: mention.created"))
      .map((frame) => JSON.parse(frame.split("\ndata: ")[1]).mention as { channelId: string; text: string; channelName: string });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.messages.length = db.reads.length = db.channelMembers.length = 0;
  seatTheCast(
    {
      addUser: (id, name) => db.addUser(id, name ?? id),
      join: (userId, serverId, role) => db.join(userId, serverId, role),
      listOn: (channel, userId) => db.listOn(channel, `member-${userId}-${SERVER}`),
    },
    () => {},
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, id, { isPrivate: isPrivate(id) });
    },
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const abort of aborts.splice(0)) abort.abort();
  vi.restoreAllMocks();
});

describe.each(matrix)("a $person and the $channel channel", ({ channel, person, reads }) => {
  const id = channelId(channel);
  const who = cast[person];

  it(`${reads ? "has" : "has no"} unread state for it`, async () => {
    await send(writerFor(person), "something new", id);
    as(who);
    const res = await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: SERVER }));
    if (person === "stranger") return expect(res.status).toBe(403);
    const { channels } = await res.json();
    if (reads) expect(channels[id]).toEqual({ unread: true, mentions: 0 });
    else expect(Object.keys(channels)).not.toContain(id);
    // Whatever the rest, the public channel is told the same to everyone in the server
    expect(channels[PUBLIC]).toEqual(id === PUBLIC ? { unread: true, mentions: 0 } : { unread: false, mentions: 0 });
  });

  it(`${reads ? "counts" : "does not count"} a message that mentions them`, async () => {
    const sent = await send(writerFor(person), `look <@${who}>`, id);
    expect(sent.status).toBe(201);
    const stored = db.messages.find((m) => m.id === sent.body.id)!;
    expect(stored.mentions).toEqual(reads ? [{ userId: who }] : []);
    // A mention of a member who cannot read is left as their plain name, and of someone outside the server as it always was: never as a token
    const plain = person === "stranger" ? who : who[0].toUpperCase() + who.slice(1);
    expect(stored.content).toBe(reads ? `look <@${who}>` : `look @${plain}`);

    if (person === "stranger") return;
    as(who);
    const { channels } = await (await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: SERVER }))).json();
    if (reads) expect(channels[id]).toEqual({ unread: true, mentions: 1 });
    else expect(Object.keys(channels)).not.toContain(id);
  });

  it(`${reads ? "moves" : "cannot move"} their read marker`, async () => {
    const written = await send(writerFor(person), "read this", id);
    as(who);
    const res = await READ(new NextRequest("http://localhost/api", json({ upTo: written.body.id })), ctx({ id: SERVER, channelId: id }));
    expect(res.status).toBe(reads ? 200 : person === "stranger" ? 403 : 404);
    expect(db.reads).toHaveLength(reads ? 1 : 0);
    if (!reads && person !== "stranger") expect(await res.json()).toEqual({ error: "Channel not found" });
  });

  it(`${reads ? "is told" : "is not told"} of a mention on their own stream`, async () => {
    const notices = await openUserStream(who);
    await send(writerFor(person), `ping <@${who}> please`, id);
    await flush();
    expect(notices().map((n) => n.channelId)).toEqual(reads ? [id] : []);
  });

  it(`${reads ? "hears" : "does not hear"} the channel's events on the server's stream`, async () => {
    const stream = await openServerStream(who);
    if (person === "stranger") return expect(stream.status).toBe(403);
    await send(writerFor(person), "an event for the channel", id);
    expect(await stream.frames()).toEqual(reads ? ["message.created"] : []);
  });
});

describe("a mention at the moment of sending", () => {
  it("is not announced to someone who stopped being able to read the channel after the message was saved", async () => {
    const notices = await openUserStream(cast.member);
    // The message was saved while lina was on the list; she is taken off before the notice goes out
    db.channelMembers.length = 0;
    await announceMentions({
      serverId: SERVER,
      channelId: PRIVATE,
      messageId: "msg-x",
      content: `<@${cast.member}> look`,
      author: { id: cast.owner, name: "Olga" },
      mentioned: [cast.member],
    });
    await flush();
    expect(notices()).toEqual([]);
  });

  it("is announced to a moderator who is not on the list, and to the owner", async () => {
    const moderator = await openUserStream(cast.moderator);
    const owner = await openUserStream(cast.owner);
    await send(cast.member, `<@${cast.moderator}> and <@${cast.owner}>`, PRIVATE);
    await flush();
    expect(moderator().map((n) => n.channelId)).toEqual([PRIVATE]);
    expect(owner().map((n) => n.channelId)).toEqual([PRIVATE]);
  });

  it("names the people of one message separately: a reader gets the notice, the person who cannot read does not", async () => {
    const reader = await openUserStream(cast.member);
    const outsider = await openUserStream(cast.outsider);
    await send(cast.owner, `<@${cast.member}> and <@${cast.outsider}>`, PRIVATE);
    await flush();
    expect(reader()).toHaveLength(1);
    expect(outsider()).toEqual([]);
    // The notice that goes out does not name the other person's token either
    expect(JSON.stringify(reader())).not.toContain(`<@${cast.outsider}>`);
  });
});

describe("who is told of the state of the list", () => {
  it("leaves a private channel out of the unread state of everyone it is closed to, whoever wrote in it", async () => {
    await send(cast.member, "a word in the private channel", PRIVATE);
    await send(cast.owner, "a word in the public one", PUBLIC);
    as(cast.outsider);
    const { channels } = await (await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: SERVER }))).json();
    expect(channels).toEqual({ [PUBLIC]: { unread: true, mentions: 0 } });
  });

  it("brings a channel into the unread state of someone put on the list afterwards, its history included", async () => {
    await send(cast.owner, "before otto was put on the list", PRIVATE);
    db.listOn(PRIVATE, `member-${cast.outsider}-${SERVER}`);
    as(cast.outsider);
    const first = await (await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: SERVER }))).json();
    // Their membership of the server is older than the message, so what was written before they were listed is theirs to read
    expect(first.channels[PRIVATE]).toEqual({ unread: true, mentions: 0 });
  });

  it("takes a channel out of the unread state at once when the person comes off the list", async () => {
    await send(cast.owner, "something for the list", PRIVATE);
    as(cast.member);
    const before = await (await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: SERVER }))).json();
    expect(before.channels[PRIVATE]).toEqual({ unread: true, mentions: 0 });
    db.channelMembers.length = 0;
    const after = await (await UNREAD(new NextRequest("http://localhost/api"), ctx({ id: SERVER }))).json();
    expect(Object.keys(after.channels)).toEqual([PUBLIC]);
  });
});
