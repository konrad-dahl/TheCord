// @vitest-environment node
// What a block does to the messages a person reads: the reader's own blocks mark the blocked author's messages in the
// channel's list, in the window around a message and in the search hits, and nothing else is marked. The blocked person's
// own reads carry no mark and no trace of the block. The routes and rbac.ts are the real ones over an in-memory database.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSearchDb } = await import("./fake-search-db");
  return { db: createFakeSearchDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/search-db", () => ({ searchRows: db.searchRowsLike }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { GET as LIST } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { GET as SEARCH } from "@/app/api/servers/[id]/search/route";
import { blockedAmong, markBlockedAuthors } from "@/lib/blocks";

type Wire = { id: string; content: string; authorBlocked?: boolean };

async function list(userId: string, query = "") {
  session.userId = userId;
  const res = await LIST(new NextRequest(`http://localhost/api/x/messages?${query}`), { params: Promise.resolve({ id: "s1", channelId: "c1" }) });
  return { status: res.status, body: (await res.json()) as { messages: Wire[] } };
}

async function search(userId: string, q: string) {
  session.userId = userId;
  const res = await SEARCH(new NextRequest(`http://localhost/api/servers/s1/search?q=${q}`), { params: Promise.resolve({ id: "s1" }) });
  return { status: res.status, body: (await res.json()) as { results: { message: Wire }[] } };
}

const block = (blockerId: string, blockedId: string) => db.moderation.blocks.push({ id: `b-${blockerId}-${blockedId}`, blockerId, blockedId, createdAt: new Date() });

beforeEach(() => {
  db.reset();
  db.moderation.blocks.length = 0;
  for (const id of ["alice", "bob", "carla"]) db.addUser(id, id[0].toUpperCase() + id.slice(1));
  db.addChannel("c1", "s1", "general");
  for (const id of ["alice", "bob", "carla"]) db.join(id, "s1");
  db.post("c1", "alice", "hello from alice, the stove", 1);
  db.post("c1", "bob", "hello from bob, the stove", 2);
  db.post("c1", "carla", "hello from carla, the stove", 3);
});

describe("the channel's messages for a person who blocked an author", () => {
  it("marks the blocked author's messages and leaves their text in place", async () => {
    block("alice", "bob");
    const { status, body } = await list("alice");
    expect(status).toBe(200);
    const bob = body.messages.find((m) => m.content.includes("from bob"))!;
    expect(bob.authorBlocked).toBe(true);
    expect(bob.content).toBe("hello from bob, the stove");
  });

  it("leaves the key off every other message, the reader's own included", async () => {
    block("alice", "bob");
    const { body } = await list("alice");
    for (const message of body.messages.filter((m) => !m.content.includes("from bob"))) expect(message).not.toHaveProperty("authorBlocked");
  });

  it("marks nothing when the reader has blocked nobody", async () => {
    const { body } = await list("alice");
    for (const message of body.messages) expect(message).not.toHaveProperty("authorBlocked");
  });

  it("marks in the window around a message as well", async () => {
    block("alice", "bob");
    const target = db.messages.find((m) => m.authorUserId === "carla")!;
    const { body } = await list("alice", `around=${target.id}`);
    expect(body.messages.filter((m) => m.authorBlocked).map((m) => m.content)).toEqual(["hello from bob, the stove"]);
  });

  it("reads the blocks of the reader only: the blocked person and a third person see no mark", async () => {
    block("alice", "bob");
    for (const reader of ["bob", "carla"]) {
      const { body } = await list(reader);
      expect(body.messages).toHaveLength(3);
      expect(JSON.stringify(body)).not.toContain("authorBlocked");
    }
  });

  it("marks only in the direction of the block: a person blocked by the author reads the author unmarked", async () => {
    block("bob", "alice");
    const { body } = await list("alice");
    expect(JSON.stringify(body)).not.toContain("authorBlocked");
    expect((await list("bob")).body.messages.find((m) => m.content.includes("from alice"))!.authorBlocked).toBe(true);
  });

  it("keeps marking a person's messages after they were removed from the server, since the account is what is blocked", async () => {
    block("alice", "bob");
    db.remove("bob", "s1");
    const { body } = await list("alice");
    expect(body.messages.find((m) => m.content.includes("from bob"))!.authorBlocked).toBe(true);
  });

  it("stops marking when the block is lifted", async () => {
    block("alice", "bob");
    db.moderation.blocks.length = 0;
    expect(JSON.stringify((await list("alice")).body)).not.toContain("authorBlocked");
  });

  it("asks the database about the authors of the page only, once", async () => {
    block("alice", "bob");
    const findMany = vi.spyOn(db.prisma.userBlock, "findMany");
    await list("alice");
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0]).toMatchObject({ where: { blockerId: "alice", blockedId: { in: expect.arrayContaining(["bob", "carla"]) } } });
    findMany.mockRestore();
  });
});

describe("the search hits for a person who blocked an author", () => {
  it("marks a hit written by the blocked author and no other", async () => {
    block("alice", "bob");
    const { status, body } = await search("alice", "stove");
    expect(status).toBe(200);
    expect(body.results).toHaveLength(3);
    const marked = body.results.filter((r) => r.message.authorBlocked).map((r) => r.message.content);
    expect(marked).toEqual(["hello from bob, the stove"]);
  });

  it("marks nothing in the blocked person's own search", async () => {
    block("alice", "bob");
    expect(JSON.stringify((await search("bob", "stove")).body)).not.toContain("authorBlocked");
  });
});

describe("markBlockedAuthors", () => {
  const person = (id: string) => ({ id, name: id, avatarId: null });

  it("marks the quote of a reply whose original the reader blocked, and the reply itself only when its own author is blocked", async () => {
    block("alice", "bob");
    const reply = { id: "r1", author: person("carla"), replyTo: { id: "m-bob", excerpt: "hello", author: person("bob") } };
    const [marked] = await markBlockedAuthors("alice", [reply]);
    expect(marked.replyTo).toEqual({ id: "m-bob", excerpt: "hello", author: person("bob"), authorBlocked: true });
    expect(marked).not.toHaveProperty("authorBlocked");
    // The message the page was given is left as it was
    expect(reply.replyTo).not.toHaveProperty("authorBlocked");
  });

  it("leaves a quote of someone else, and a message with no author, unmarked", async () => {
    block("alice", "bob");
    const messages = [
      { id: "a", author: null, replyTo: null },
      { id: "b", author: person("carla"), replyTo: { id: "x", excerpt: "x", author: null } },
      { id: "c", author: person("carla"), replyTo: { id: "y", excerpt: "y", author: person("carla") } },
    ];
    const marked = await markBlockedAuthors("alice", messages);
    expect(JSON.stringify(marked)).not.toContain("authorBlocked");
  });

  it("asks nothing when no message has an author to ask about", async () => {
    const findMany = vi.spyOn(db.prisma.userBlock, "findMany");
    await markBlockedAuthors("alice", [{ id: "a", author: null }]);
    expect(await blockedAmong("alice", [null, undefined, "alice"])).toEqual(new Set());
    expect(findMany).not.toHaveBeenCalled();
    findMany.mockRestore();
  });
});
