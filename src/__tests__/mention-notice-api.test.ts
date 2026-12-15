// @vitest-environment node
// A mention reaches the mentioned person on their own stream (GET /api/me/stream), through the real routes over the
// in-memory database: who is told, what the notice holds (and what it leaves out), and that a failure in telling never
// fails the message. The browser's side is in notifications-ui.test.tsx.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { GET as USER_STREAM } from "@/app/api/me/stream/route";
import { NOTIFICATION_TEXT_LENGTH } from "@/lib/notifications";

const as = (userId: string | null) => {
  session.userId = userId;
};
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

async function send(userId: string, content: string, over: { clientId?: string; channelId?: string } = {}) {
  as(userId);
  const res = await SEND(
    new NextRequest("http://localhost/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: over.clientId ?? crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1 }),
    }),
    ctx({ id: "s1", channelId: over.channelId ?? "c1" }),
  );
  return { status: res.status, body: await res.json() };
}

const decoder = new TextDecoder();
const aborts: AbortController[] = [];

/** Opens a person's user stream; resolves to a function that returns the frames received after the connect frame. */
async function listen(userId: string) {
  as(userId);
  const abort = new AbortController();
  aborts.push(abort);
  const res = await USER_STREAM(new NextRequest("http://localhost/api/me/stream", { signal: abort.signal }));
  const reader = res.body!.getReader();
  await reader.read(); // the connect frame
  let received = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      received += decoder.decode(value);
    }
  })().catch(() => {});
  return () => {
    const frames = received
      .split("\n\n")
      .filter((frame) => frame.startsWith("event: mention.created"))
      .map((frame) => JSON.parse(frame.split("\ndata: ")[1]));
    return { raw: received, mentions: frames as { type: string; mention: Record<string, unknown> }[] };
  };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.messages.length = db.reads.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.nameServer("s1", "Design crew");
  db.addChannel("c1", "s1", "general");
  db.addChannel("c2", "s1", "critique");
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.join("carla", "s1");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const abort of aborts.splice(0)) abort.abort();
  vi.restoreAllMocks();
});

describe("a message that mentions someone", () => {
  it("reaches the mentioned person's stream with where it was said, who said it and a plain line of text", async () => {
    const alice = await listen("alice");
    const sent = await send("bob", "<@alice> have a **look** at the `draft`, https://example.test/a");
    expect(sent.status).toBe(201);
    await flush();

    const [notice, ...rest] = alice().mentions;
    expect(rest).toEqual([]);
    expect(notice).toEqual({
      type: "mention.created",
      mention: {
        reason: "mention",
        messageId: sent.body.id,
        serverId: "s1",
        serverName: "Design crew",
        channelId: "c1",
        channelName: "general",
        author: { id: "bob", name: "Bob", avatarId: null },
        text: "@Alice have a look at the draft, https://example.test/a",
      },
    });
  });

  it("names the channel the message was written in", async () => {
    const alice = await listen("alice");
    await send("bob", "<@alice> and here", { channelId: "c2" });
    await flush();
    expect(alice().mentions[0].mention).toMatchObject({ channelId: "c2", channelName: "critique" });
  });

  it("tells each mentioned person, once, and nobody else: not the author, not a member who was not mentioned", async () => {
    const alice = await listen("alice");
    const bob = await listen("bob");
    const carla = await listen("carla");
    await send("bob", "<@alice> <@alice> and <@carla>, meet at ten");
    await flush();

    expect(alice().mentions).toHaveLength(1);
    expect(carla().mentions).toHaveLength(1);
    expect(alice().mentions[0].mention.text).toBe("@Alice @Alice and @Carla, meet at ten");
    expect(bob().mentions).toEqual([]);
  });

  it("is not sent for a message nobody is mentioned in, and costs no lookup", async () => {
    const alice = await listen("alice");
    await send("bob", "good morning");
    await flush();
    expect(alice().mentions).toEqual([]);
    expect(db.prisma.user.findMany).not.toHaveBeenCalled();
    // Only the route's own check of the channel; the one lookup of who chose to hear everything finds nobody
    expect(db.prisma.channel.findFirst).toHaveBeenCalledTimes(1);
  });

  it("is not sent for a person's mention of themselves, or of someone outside the server", async () => {
    db.addUser("dmitri", "Dmitri");
    const bob = await listen("bob");
    const dmitri = await listen("dmitri");
    await send("bob", "note to <@bob>, and to <@dmitri> who is not here");
    await flush();
    expect(bob().mentions).toEqual([]);
    expect(dmitri().mentions).toEqual([]);
  });

  it("is sent once when the same send is repeated", async () => {
    const alice = await listen("alice");
    const clientId = crypto.randomUUID();
    await send("bob", "<@alice> once", { clientId });
    await send("bob", "<@alice> once", { clientId });
    await flush();
    expect(alice().mentions).toHaveLength(1);
  });

  it("goes to every open connection of the person, on whatever page they are", async () => {
    const laptop = await listen("alice");
    const phone = await listen("alice");
    await send("bob", "<@alice> ping");
    await flush();
    expect(laptop().mentions).toHaveLength(1);
    expect(phone().mentions).toHaveLength(1);
  });

  it("carries no email address, and no other member's data", async () => {
    const alice = await listen("alice");
    await send("bob", "<@alice> hi <@carla>");
    await flush();
    const { raw } = alice();
    expect(raw).not.toContain("example.test");
    expect(raw).not.toContain("email");
  });

  it("cuts a long message to a line the notification can carry", async () => {
    const alice = await listen("alice");
    await send("bob", `<@alice> ${"word ".repeat(100)}`);
    await flush();
    const text = alice().mentions[0].mention.text as string;
    expect(Array.from(text)).toHaveLength(NOTIFICATION_TEXT_LENGTH + 1);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("when telling fails", () => {
  it("still saves the message and answers 201", async () => {
    const real = db.prisma.channel.findFirst.getMockImplementation()!;
    // The first call is the route's own check; the one after it is the notice's lookup
    db.prisma.channel.findFirst.mockImplementationOnce(real).mockRejectedValueOnce(new Error("database went away"));

    const alice = await listen("alice");
    const sent = await send("bob", "<@alice> are you there");
    await flush();

    expect(sent.status).toBe(201);
    expect(db.messages.some((m) => m.id === sent.body.id)).toBe(true);
    expect(alice().mentions).toEqual([]);
    expect(console.error).toHaveBeenCalledWith("Mention notice failed:", expect.any(Error));
  });
});
