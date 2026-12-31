// @vitest-environment node
// What an account's deletion does to its direct conversations: the other person keeps the conversation, which then has a deleted user on
// the other side and takes nothing new, and a conversation goes when both people are gone. The export's side of the encrypted
// conversations is in e2ee-direct-api.test.ts.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeDirectDb } = await import("./fake-direct-db");
  return { db: createFakeDirectDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { GET as CONVERSATION } from "@/app/api/conversations/[id]/route";
import { GET as LIST } from "@/app/api/conversations/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

const deleteAccount = async (userId: string) => {
  session.userId = userId;
  const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
  expect(res.status).toBe(200);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("E2EE_ENABLED", "true");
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
  db.directs.push({ conversationId: "alice-bob", groupId: "g1" });
});

describe("deleting the account", () => {
  it("leaves the conversation to the other person, with a deleted user on the other side, and nothing more can be sent in it", async () => {
    await deleteAccount("alice");
    expect(db.conversations.find((c) => c.id === "alice-bob")).toMatchObject({ userOneId: null, userTwoId: "bob" });

    session.userId = "bob";
    expect((await (await LIST()).json()).conversations).toEqual([{ id: "alice-bob", other: null, last: null, unread: 0, e2eeGroupId: "g1" }]);
    const read = await CONVERSATION(new NextRequest("http://localhost/api"), ctx({ id: "alice-bob" }));
    expect((await read.json()).conversation).toEqual({ id: "alice-bob", other: null, canSend: false });
  });

  it("deletes the conversation when both people are gone, and no other", async () => {
    await deleteAccount("alice");
    expect(db.conversations.map((c) => c.id)).toContain("alice-bob");

    await deleteAccount("bob");
    expect(db.conversations.map((c) => c.id)).not.toContain("alice-bob");
    expect(db.directs).toHaveLength(0);
    // The conversation with carla lost its alice side only
    expect(db.conversations.find((c) => c.id === "alice-carla")).toMatchObject({ userOneId: null, userTwoId: "carla" });
  });

  it("removes the account and the conversations with no one left in one transaction", async () => {
    await deleteAccount("alice");
    expect(db.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(db.prisma.conversation.deleteMany).toHaveBeenCalledWith({ where: { userOneId: null, userTwoId: null } });
  });
});
