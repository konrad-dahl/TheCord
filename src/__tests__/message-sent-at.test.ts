// @vitest-environment node
// The stored sentAt of a channel message is the server's time at the write, whatever time the body names, so a member
// whose clock is minutes off neither stays pinned under later messages nor lands in the history. The direct message
// route is covered in direct-api.test.ts.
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
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const nearNow = (iso: string) => Math.abs(new Date(iso).getTime() - Date.now()) < 1000;

beforeEach(() => {
  vi.clearAllMocks();
  db.users.length = db.members.length = db.channels.length = db.messages.length = db.reads.length = 0;
  db.addUser("alice", "Alice");
  db.nameServer("s1", "Design crew");
  db.addChannel("c1", "s1", "general");
  db.join("alice", "s1");
});

describe("POST /api/servers/[id]/channels/[channelId]/messages: sentAt", () => {
  it.each([
    ["four minutes ahead", minutes(4)],
    ["four minutes behind", minutes(-4)],
    ["an hour behind, which the old clock check refused", minutes(-60)],
    ["not a time at all", "yesterday"],
    ["absent", undefined],
  ])("stores the server's time when the body says %s", async (_label, sentAt) => {
    const sent = await send({ sentAt });
    expect(sent.status).toBe(201);
    expect(nearNow(sent.body.sentAt)).toBe(true);
    expect(nearNow(db.messages[0].sentAt.toISOString())).toBe(true);
  });

  it("keeps a repeated send as the first one was stored", async () => {
    const clientId = crypto.randomUUID();
    const first = await send({ clientId, sentAt: minutes(4) });
    const again = await send({ clientId, sentAt: minutes(-4) });
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.sentAt).toBe(first.body.sentAt);
    expect(db.messages).toHaveLength(1);
  });
});
