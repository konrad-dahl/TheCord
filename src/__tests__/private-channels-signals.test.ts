// @vitest-environment node
// Who hears the events of a private channel on the server's stream, for each of the five people the cast describes
// (private-channels-cast.ts), over the real stream route and the real access rule with an in-memory database (fake-chat-db.ts).
// Whoever may not read the channel hears none of its events.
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

import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";
import { POST as TYPING } from "@/app/api/servers/[id]/channels/[channelId]/typing/route";
import { resetTypingLimit } from "@/lib/realtime/typing-limit";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast, type Person } from "./private-channels-cast";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const as = (userId: string | null) => {
  session.userId = userId;
};
const decoder = new TextDecoder();
const aborts: AbortController[] = [];

/** Someone who is in the server and writes: the owner, or the moderator when the owner is the one being written about. */
const writerFor = (person: Person) => (person === "owner" ? cast.moderator : cast.owner);

async function type(userId: string, channel: string) {
  as(userId);
  resetTypingLimit();
  const res = await TYPING(new NextRequest("http://localhost/api", { method: "POST" }), ctx({ id: SERVER, channelId: channel }));
  expect(res.status).toBe(204);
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

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.channelMembers.length = 0;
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

  it(`${reads ? "hears" : "does not hear"} the channel's events on the server's stream`, async () => {
    const stream = await openServerStream(who);
    if (person === "stranger") return expect(stream.status).toBe(403);
    await type(writerFor(person), id);
    expect(await stream.frames()).toEqual(reads ? ["typing"] : []);
  });
});

describe("when the list changes", () => {
  it("is heard by somebody put on it from the next event on, and no longer by somebody taken off", async () => {
    const outsider = await openServerStream(cast.outsider);
    const member = await openServerStream(cast.member);
    await type(cast.owner, PRIVATE);
    db.channelMembers.length = 0;
    db.listOn(PRIVATE, `member-${cast.outsider}-${SERVER}`);
    await type(cast.moderator, PRIVATE);
    expect(await outsider.frames()).toEqual(["typing"]);
    expect(await member.frames()).toEqual(["typing"]);
  });
});
