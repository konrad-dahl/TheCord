// @vitest-environment node
// A message written through the route stores the account as its author, next to the membership, so a kick or a ban
// that removes the membership leaves the author.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

async function send(body: Record<string, unknown>) {
  session.userId = "alice";
  const res = await SEND(
    new NextRequest("http://localhost/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: crypto.randomUUID(), content: "hello", sequence: 1, ...body }),
    }),
    { params: Promise.resolve({ id: "s1", channelId: "c1" }) },
  );
  return { status: res.status, body: await res.json() };
}
beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.messages.length = db.reads.length = 0;
  db.addUser("alice", "Alice");
  db.nameServer("s1", "Design crew");
  db.addChannel("c1", "s1", "general");
  db.join("alice", "s1");
});

describe("POST /api/servers/[id]/channels/[channelId]/messages: author", () => {
  it("stores the account as the author and answers with it", async () => {
    const sent = await send({});
    expect(sent.status).toBe(201);
    expect(db.messages[0].authorUserId).toBe("alice");
    expect(db.messages[0].memberId).toBe("member-alice-s1");
    expect(sent.body.author).toEqual({ id: "alice", name: "Alice", avatarId: null });
  });
});
