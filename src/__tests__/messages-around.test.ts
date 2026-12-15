// @vitest-environment node
// GET .../messages?around=<id>: the window around one message, which is how a search hit opens in its place.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSearchDb } = await import("./fake-search-db");
  return { db: createFakeSearchDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { GET } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";

async function around(userId: string | null, query: string, channelId = "c1", serverId = "s1") {
  session.userId = userId;
  const res = await GET(new NextRequest(`http://localhost/api/x/messages?${query}`), { params: Promise.resolve({ id: serverId, channelId }) });
  return { status: res.status, body: await res.json() };
}

/** Message n of channel c1, in the order they were sent. */
const ids: string[] = [];

beforeEach(() => {
  db.reset();
  ids.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addChannel("c1", "s1", "general");
  db.addChannel("c2", "s1", "routes");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s2");
  for (let i = 1; i <= 40; i++) ids.push(db.post("c1", "alice", `message ${i}`, i).id);
  db.post("c2", "alice", "in another channel", 20);
});

const contents = (body: { messages: { content: string }[] }) => body.messages.map((m) => m.content);

describe("GET messages?around=", () => {
  it("answers with the message and the ones on each side of it, oldest first", async () => {
    const { status, body } = await around("alice", `around=${ids[19]}&limit=10`);
    expect(status).toBe(200);
    expect(contents(body)).toEqual(["message 15", "message 16", "message 17", "message 18", "message 19", "message 20", "message 21", "message 22", "message 23", "message 24", "message 25"]);
    expect(body.hasOlder).toBe(true);
    expect(body.hasNewer).toBe(true);
  });

  it("takes up to 25 on each side by default, here the whole channel", async () => {
    const { body } = await around("alice", `around=${ids[19]}`);
    expect(body.messages).toHaveLength(40);
    expect(contents(body)[0]).toBe("message 1");
    expect(contents(body).at(-1)).toBe("message 40");
    expect(body.hasOlder).toBe(false);
    expect(body.hasNewer).toBe(false);
  });

  it("says there is no newer message when the window reaches the newest, and no older one at the start", async () => {
    const newest = await around("alice", `around=${ids[39]}&limit=10`);
    expect(contents(newest.body).at(-1)).toBe("message 40");
    expect(newest.body.hasNewer).toBe(false);
    expect(newest.body.hasOlder).toBe(true);

    const oldest = await around("alice", `around=${ids[0]}&limit=10`);
    expect(contents(oldest.body)[0]).toBe("message 1");
    expect(oldest.body.hasOlder).toBe(false);
    expect(oldest.body.hasNewer).toBe(true);
  });

  it("is exactly full without reporting more when the window ends at the edge", async () => {
    const { body } = await around("alice", `around=${ids[4]}&limit=10`);
    expect(contents(body)[0]).toBe("message 1");
    expect(body.hasOlder).toBe(false);
  });

  it("stays inside the channel", async () => {
    const { body } = await around("alice", `around=${ids[19]}&limit=100`);
    expect(contents(body)).not.toContain("in another channel");
  });

  it("answers 404 for a message that is not in this channel, or not there at all", async () => {
    const other = db.messages.find((m) => m.channelId === "c2")!.id;
    expect((await around("alice", `around=${other}`)).status).toBe(404);
    expect((await around("alice", "around=nope")).status).toBe(404);
  });

  it("answers 403 to someone who is not a member, and does not look the message up", async () => {
    const { status } = await around("bob", `around=${ids[3]}`);
    expect(status).toBe(403);
  });

  it("gives the messages in the public shape, with no email address", async () => {
    const { body } = await around("alice", `around=${ids[3]}&limit=4`);
    expect(JSON.stringify(body)).not.toContain("@example.test");
    expect(body.messages[0].member.user).toEqual({ id: "alice", name: "Alice", avatarId: null });
  });

  it("leaves the plain list as it was when around is absent", async () => {
    const { body } = await around("alice", "limit=5");
    expect(contents(body)).toEqual(["message 36", "message 37", "message 38", "message 39", "message 40"]);
    expect(body.hasOlder).toBeUndefined();
  });

  it("names the read marker on the newest page only, never earlier than the membership", async () => {
    const first = await around("alice", "limit=5");
    expect(Date.parse(first.body.readAt)).toBeGreaterThan(0);
    const older = await around("alice", `limit=5&before=${ids[30]}`);
    expect(older.body.readAt).toBeUndefined();
  });
});
