// @vitest-environment node
// Direct messages in the person's data: the export holds their own messages with the conversation id and the other
// person's display name, and never the other person's text or address; deleting the account leaves their messages in the
// other person's conversation as Deleted user, and a conversation goes when both people are gone.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeDirectDb } = await import("./fake-direct-db");
  return { db: createFakeDirectDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ...db.prisma,
    user: {
      ...db.prisma.user,
      // The export reads the person with their memberships; this person has no server
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const found = db.users.find((u) => u.id === where.id);
        return found ? { ...found, createdAt: new Date(), termsVersion: null, termsAcceptedAt: null, memberships: [], reactions: [], mentions: [], servers: [] } : null;
      }),
    },
  },
}));

import { GET as EXPORT } from "@/app/api/user/export/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { GET as MESSAGES, POST as SEND } from "@/app/api/conversations/[id]/messages/route";
import { GET as LIST } from "@/app/api/conversations/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function send(userId: string, conversationId: string, content: string, sequence: number) {
  session.userId = userId;
  const res = await SEND(
    new NextRequest("http://localhost/api", json({ clientId: crypto.randomUUID(), content, sentAt: new Date(Date.now() + sequence * 1000).toISOString(), sequence })),
    ctx({ id: conversationId }),
  );
  expect(res.status).toBe(201);
}
const exported = async (userId: string) => {
  session.userId = userId;
  const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
  expect(res.status).toBe(200);
  return res.json();
};
const deleteAccount = async (userId: string) => {
  session.userId = userId;
  const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
  expect(res.status).toBe(200);
};

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addUser("carla", null); // no name: the display name is the part of the address before the @
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.join("carla", "s1");
  db.conversations.push(
    { id: "alice-bob", userOneId: "alice", userTwoId: "bob", createdAt: new Date() },
    { id: "alice-carla", userOneId: "alice", userTwoId: "carla", createdAt: new Date() },
  );
});

describe("the export", () => {
  beforeEach(async () => {
    await send("alice", "alice-bob", "alice's own words", 1);
    await send("bob", "alice-bob", "bob's private words", 2);
    await send("alice", "alice-bob", "alice again", 3);
    await send("alice", "alice-carla", "to carla", 4);
    await send("carla", "alice-carla", "carla's words", 5);
  });

  it("holds the person's own direct messages with the conversation id and the other person's display name", async () => {
    const data = await exported("alice");
    expect(data.directMessages).toHaveLength(3);
    expect(data.directMessages.map((m: { content: string }) => m.content)).toEqual(["alice's own words", "alice again", "to carla"]);
    expect(data.directMessages[0]).toMatchObject({ conversationId: "alice-bob", withName: "Bob" });
    expect(data.directMessages[2]).toMatchObject({ conversationId: "alice-carla", withName: "carla" });
    expect(data.directMessages[0]).toHaveProperty("sentAt");
    expect(data.directMessages[0]).toHaveProperty("editedAt");
  });

  it("never holds what the other person wrote", async () => {
    const text = JSON.stringify(await exported("alice"));
    expect(text).not.toContain("bob's private words");
    expect(text).not.toContain("carla's words");
  });

  it("holds the other person's name and nothing else about them: no email address, no id", async () => {
    const entries = (await exported("alice")).directMessages;
    expect(JSON.stringify(entries)).not.toContain("@example.test");
    for (const entry of entries) expect(Object.keys(entry).sort()).toEqual(["content", "conversationId", "editedAt", "id", "sentAt", "withName"]);
  });

  it("gives the other person's export their own side only", async () => {
    const data = await exported("bob");
    expect(data.directMessages.map((m: { content: string }) => m.content)).toEqual(["bob's private words"]);
    expect(JSON.stringify(data)).not.toContain("alice's own words");
    expect(data.directMessages[0].withName).toBe("Alice");
  });

  it("gives a person with no direct messages an empty list", async () => {
    db.addUser("dmitri", "Dmitri");
    expect((await exported("dmitri")).directMessages).toEqual([]);
  });
});

describe("deleting the account", () => {
  beforeEach(async () => {
    await send("alice", "alice-bob", "from alice", 1);
    await send("bob", "alice-bob", "from bob", 2);
  });

  it("anonymises the person's messages as Deleted user and leaves the conversation to the other person", async () => {
    await deleteAccount("alice");

    session.userId = "bob";
    const history = await (await MESSAGES(new NextRequest("http://localhost/api"), ctx({ id: "alice-bob" }))).json();
    expect(history.messages.map((m: { content: string; author: unknown }) => [m.content, m.author])).toEqual([
      ["from alice", null],
      ["from bob", { id: "bob", name: "Bob", avatarId: null }],
    ]);

    const rows = (await (await LIST()).json()).conversations;
    expect(rows).toHaveLength(2 - 1); // the conversation with carla holds no message and is not listed
    expect(rows[0]).toMatchObject({ id: "alice-bob", other: null });
  });

  it("leaves the other person's messages as they were and refuses new ones", async () => {
    await deleteAccount("alice");
    expect(db.conversations.find((c) => c.id === "alice-bob")).toMatchObject({ userOneId: null, userTwoId: "bob" });
    expect(db.messages.map((m) => m.authorId)).toEqual([null, "bob"]);

    session.userId = "bob";
    const res = await SEND(
      new NextRequest("http://localhost/api", json({ clientId: crypto.randomUUID(), content: "anyone?", sentAt: new Date().toISOString(), sequence: 3 })),
      ctx({ id: "alice-bob" }),
    );
    expect(res.status).toBe(403);
  });

  it("deletes the conversation with its messages when both people are gone, and no other", async () => {
    await deleteAccount("alice");
    expect(db.conversations.map((c) => c.id)).toContain("alice-bob");

    await deleteAccount("bob");
    expect(db.conversations.map((c) => c.id)).not.toContain("alice-bob");
    expect(db.messages).toHaveLength(0);
    // The conversation with carla lost its alice side only
    expect(db.conversations.find((c) => c.id === "alice-carla")).toMatchObject({ userOneId: null, userTwoId: "carla" });
  });

  it("removes the account and the conversations with no one left in one transaction", async () => {
    await deleteAccount("alice");
    expect(db.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(db.prisma.conversation.deleteMany).toHaveBeenCalledWith({ where: { userOneId: null, userTwoId: null } });
  });
});
