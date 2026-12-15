// @vitest-environment node
// Blocking through the real routes over an in-memory database (fake-direct-db.ts): who can block whom, the block's two
// directions for opening and for sending a direct message, that the history stays readable, that only the blocker can see
// or lift a block, and that the blocked person is told nothing.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeDirectDb } = await import("./fake-direct-db");
  return { db: createFakeDirectDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));

import { POST as OPEN } from "@/app/api/conversations/route";
import { GET as CONVERSATION } from "@/app/api/conversations/[id]/route";
import { GET as MESSAGES, POST as SEND } from "@/app/api/conversations/[id]/messages/route";
import { POST as UPLOAD } from "@/app/api/conversations/[id]/attachments/route";
import { GET as LIST_BLOCKS, POST as BLOCK } from "@/app/api/blocks/route";
import { DELETE as UNBLOCK } from "@/app/api/blocks/[userId]/route";

const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const url = "http://localhost/api";

async function call(userId: string | null, run: () => Promise<Response>) {
  session.userId = userId;
  const res = await run();
  return { status: res.status, body: await res.json() };
}

const open = (userId: string, other: string) => call(userId, () => OPEN(new NextRequest(url, json("POST", { userId: other }))));
const send = (userId: string, conversationId: string, content: string) =>
  call(userId, () =>
    SEND(new NextRequest(url, json("POST", { clientId: crypto.randomUUID(), content, sequence: 1 })), ctx({ id: conversationId })),
  );
const history = (userId: string, conversationId: string) => call(userId, () => MESSAGES(new NextRequest(url), ctx({ id: conversationId })));
const conversation = (userId: string, conversationId: string) => call(userId, () => CONVERSATION(new NextRequest(url), ctx({ id: conversationId })));
const block = (userId: string | null, other: unknown) => call(userId, () => BLOCK(new NextRequest(url, json("POST", { userId: other }))));
const unblock = (userId: string, other: string) => call(userId, () => UNBLOCK(new NextRequest(url, { method: "DELETE" }), ctx({ userId: other })));
const blocks = (userId: string) => call(userId, () => LIST_BLOCKS());

// The list reads the blocked person along with the row, as the real query selects them
const blockModel = db.prisma.userBlock as unknown as { findMany: (args: never) => Promise<Record<string, unknown>[]> };
const plainFindMany = blockModel.findMany;
blockModel.findMany = async (args) => (await plainFindMany(args)).map((row) => ({ ...row, blocked: db.users.find((u) => u.id === row.blockedId) }));

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.moderation.blocks.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", "Carla");
  db.addUser("frida", "Frida");
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.join("carla", "s1");
  db.join("frida", "s3");
});

describe("making and lifting a block", () => {
  it("blocks a person who shares a server: 201, then 200 for the same block", async () => {
    expect((await block("alice", "bob")).status).toBe(201);
    expect((await block("alice", "bob")).status).toBe(200);
    expect(db.moderation.blocks).toHaveLength(1);
    expect(db.moderation.blocks[0]).toMatchObject({ blockerId: "alice", blockedId: "bob" });
  });

  it("refuses a block of oneself: 400", async () => {
    expect((await block("alice", "alice")).status).toBe(400);
    expect(db.moderation.blocks).toHaveLength(0);
  });

  it("answers 404 for a person the blocker knows nothing of, as for an id that does not exist", async () => {
    expect((await block("alice", "frida")).status).toBe(404);
    expect((await block("alice", "nobody")).status).toBe(404);
    expect(db.moderation.blocks).toHaveLength(0);
  });

  it("can still block someone met in a conversation after the two stop sharing a server", async () => {
    await open("alice", "bob");
    db.leave("bob", "s1");
    expect((await block("alice", "bob")).status).toBe(201);
  });

  it("needs a signed-in person and a user id", async () => {
    expect((await block(null, "bob")).status).toBe(401);
    expect((await block("alice", 42)).status).toBe(400);
    expect((await blocks("alice")).status).toBe(200);
  });

  it("lists only the caller's own blocks, in the public shape", async () => {
    await block("alice", "bob");
    const mine = await blocks("alice");
    expect(mine.body.ids).toEqual(["bob"]);
    expect(mine.body.blocks).toHaveLength(1);
    expect(mine.body.blocks[0].user).toEqual({ id: "bob", name: "Bob", avatarId: null });
    expect(JSON.stringify(mine.body)).not.toContain("example.test");
    // The blocked person, and anyone else, read no block
    expect((await blocks("bob")).body).toEqual({ blocks: [], ids: [] });
    expect((await blocks("carla")).body).toEqual({ blocks: [], ids: [] });
  });

  it("lifts only the caller's own block; the other direction is not theirs to lift", async () => {
    await block("alice", "bob");
    await unblock("bob", "alice");
    expect(db.moderation.blocks).toHaveLength(1);
    expect((await unblock("alice", "bob")).status).toBe(200);
    expect(db.moderation.blocks).toHaveLength(0);
    expect((await unblock("alice", "bob")).status).toBe(200);
  });
});

describe("a block works both ways for direct messages", () => {
  it.each([
    ["the blocker", "alice", "bob"],
    ["the blocked person", "bob", "alice"],
  ])("refuses %s a new conversation", async (_who, from, to) => {
    await block("alice", "bob");
    const res = await open(from, to);
    expect(res.status).toBe(403);
    expect(db.conversations).toHaveLength(0);
  });

  it("answers the blocked person exactly as it answers a person with no shared server", async () => {
    await block("alice", "bob");
    const blockedAnswer = await open("bob", "alice");
    const strangerAnswer = await open("frida", "alice");
    expect(blockedAnswer).toEqual(strangerAnswer);
  });

  it("does not touch a third person", async () => {
    await block("alice", "bob");
    expect((await open("carla", "alice")).status).toBe(201);
    expect((await open("carla", "bob")).status).toBe(201);
  });

  it.each([
    ["the blocker", "alice"],
    ["the blocked person", "bob"],
  ])("refuses %s a message in a conversation that was open before the block", async (_who, from) => {
    const opened = await open("alice", "bob");
    const id = opened.body.conversation.id;
    expect((await send("alice", id, "before")).status).toBe(201);
    await block("alice", "bob");
    expect((await send(from, id, "after")).status).toBe(403);
    expect(db.messages.map((m) => m.content)).toEqual(["before"]);
  });

  it("refuses a file for the composer from either of the two", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    await block("alice", "bob");
    for (const who of ["alice", "bob"]) {
      session.userId = who;
      const res = await UPLOAD(
        new NextRequest(`${url}?name=a.txt`, { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" }),
        ctx({ id }),
      );
      expect(res.status).toBe(403);
    }
  });

  it("leaves the history readable to both, and says the same to both: the person cannot send", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    await send("alice", id, "hello");
    await send("bob", id, "hi");
    await block("bob", "alice");

    for (const who of ["alice", "bob"]) {
      expect((await history(who, id)).body.messages.map((m: { content: string }) => m.content)).toEqual(["hello", "hi"]);
      const info = await conversation(who, id);
      expect(info.body.conversation.canSend).toBe(false);
      // Nothing in the answer says who blocked whom
      expect(Object.keys(info.body.conversation).sort()).toEqual(["canSend", "id", "other"]);
    }
  });

  it("marks the blocked person's messages for the blocker's own read, and for nobody else's", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    await send("alice", id, "hello");
    await send("bob", id, "hi");
    await block("alice", "bob");

    const mine = (await history("alice", id)).body.messages as { content: string; authorBlocked?: boolean }[];
    expect(mine.map((m) => [m.content, m.authorBlocked ?? false])).toEqual([["hello", false], ["hi", true]]);
    // The text is still there, so the blocker can open it; the blocked person's own read holds no trace of the block
    expect(mine[1].content).toBe("hi");
    expect(JSON.stringify((await history("bob", id)).body)).not.toContain("authorBlocked");
  });

  it("marks only in the direction of the block, and stops when it is lifted", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    await send("alice", id, "hello");
    await send("bob", id, "hi");
    await block("bob", "alice");
    const bobsRead = (await history("bob", id)).body.messages as { content: string; authorBlocked?: boolean }[];
    expect(bobsRead.filter((m) => m.authorBlocked).map((m) => m.content)).toEqual(["hello"]);
    expect(JSON.stringify((await history("alice", id)).body)).not.toContain("authorBlocked");
    await unblock("bob", "alice");
    expect(JSON.stringify((await history("bob", id)).body)).not.toContain("authorBlocked");
  });

  it("lets both write again once the block is lifted", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    await block("alice", "bob");
    expect((await send("bob", id, "no")).status).toBe(403);
    await unblock("alice", "bob");
    expect((await send("bob", id, "yes")).status).toBe(201);
    expect((await send("alice", id, "yes")).status).toBe(201);
    expect((await open("bob", "alice")).status).toBe(200);
  });

  it("holds when both have blocked each other, until both lift", async () => {
    const id = (await open("alice", "bob")).body.conversation.id;
    await block("alice", "bob");
    await block("bob", "alice");
    await unblock("alice", "bob");
    expect((await send("alice", id, "still no")).status).toBe(403);
    await unblock("bob", "alice");
    expect((await send("alice", id, "now yes")).status).toBe(201);
  });
});
