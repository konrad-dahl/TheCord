// @vitest-environment node
// Editing a channel message asks what sending asks, keeps an edit trail while a report is open, and a repeated client id
// never answers with another person's message. The routes are the real ones over the in-memory social database, with the
// real rbac.ts under them.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => {
  const find = () => db.users.find((u) => u.id === session.userId) ?? null;
  return { getAcceptedUser: async () => ({ user: find(), refusal: null }), getAuthenticatedUser: async () => find() };
});

import { PATCH as EDIT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { GET as TRAIL } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/edits/route";
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, body: unknown) =>
  new NextRequest("http://localhost/api", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const edit = (userId: string, messageId: string, content: string) => {
  session.userId = userId;
  return EDIT(json("PATCH", { content }), ctx({ id: "s1", channelId: "c1", messageId }));
};
const trail = async (userId: string, messageId: string, channelId = "c1") => {
  session.userId = userId;
  const res = await TRAIL(new NextRequest("http://localhost/api"), ctx({ id: "s1", channelId, messageId }));
  return { status: res.status, body: await res.json() };
};
const send = (userId: string, clientId: string, content: string) => {
  session.userId = userId;
  return SEND(json("POST", { clientId, content, sentAt: new Date().toISOString(), sequence: 1 }), ctx({ id: "s1", channelId: "c1" }));
};
const report = (messageId: string, over: Record<string, unknown> = {}) =>
  db.moderation.reports.push({ id: `r-${db.moderation.reports.length + 1}`, targetMessageId: messageId, handledAt: null, serverId: "s1", reason: "OTHER", ...over });

let mine: string;
beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.moderation.reports.length = 0;
  for (const id of ["owner", "mod", "guest", "guest2", "outsider"]) db.addUser(id, id);
  db.addServer("s1", "owner");
  db.addChannel("c1", "s1");
  db.join("owner", "s1", "OWNER");
  db.join("mod", "s1", "MODERATOR");
  db.join("guest", "s1", "GUEST");
  db.join("guest2", "s1", "GUEST");
  mine = db.post("c1", "guest", "first words").id;
});

describe("editing needs the right to post, as sending does", () => {
  it("answers 403 to a guest who has been made read only, and leaves the text as it was", async () => {
    // The owner turns the server read only for guests after the guest had written
    db.servers[0].isRestricted = true;
    const res = await edit("guest", mine, "rewritten");
    expect(res.status).toBe(403);
    expect(db.messages.find((m) => m.id === mine)!.content).toBe("first words");
    expect(db.messages.find((m) => m.id === mine)!.editedAt).toBeNull();
    // Sending is refused for the same person with the same answer
    expect((await send("guest", crypto.randomUUID(), "new")).status).toBe(403);
  });

  it("still lets the guest edit while guests may post, and an owner or moderator edit in a read only server", async () => {
    expect((await edit("guest", mine, "better words")).status).toBe(200);
    db.servers[0].isRestricted = true;
    const modsOwn = db.post("c1", "mod", "from the moderator").id;
    expect((await edit("mod", modsOwn, "moderator, edited")).status).toBe(200);
    const ownersOwn = db.post("c1", "owner", "from the owner").id;
    expect((await edit("owner", ownersOwn, "owner, edited")).status).toBe(200);
  });

  it("answers 403 to someone who is no longer a member of the server", async () => {
    db.members.splice(db.members.findIndex((m) => m.userId === "guest"), 1);
    db.messages.find((m) => m.id === mine)!.memberId = null;
    const res = await edit("guest", mine, "from outside");
    expect(res.status).toBeGreaterThanOrEqual(403);
    expect(res.status).toBeLessThanOrEqual(404);
    expect(db.messages.find((m) => m.id === mine)!.content).toBe("first words");
  });
});

describe("the edit trail", () => {
  it("keeps the earlier text of a message edited while a report of it is open, oldest first", async () => {
    report(mine);
    expect((await edit("guest", mine, "second words")).status).toBe(200);
    expect((await edit("guest", mine, "third words")).status).toBe(200);
    expect(db.edits.map((e) => e.previousContent)).toEqual(["first words", "second words"]);
    expect(db.messages.find((m) => m.id === mine)!.content).toBe("third words");
  });

  it("keeps nothing for a message with no report, or whose report has been handled, or that another message's report names", async () => {
    expect((await edit("guest", mine, "second words")).status).toBe(200);
    report(mine, { handledAt: new Date("2026-12-15T10:00:00Z") });
    expect((await edit("guest", mine, "third words")).status).toBe(200);
    report("some-other-message");
    expect((await edit("guest", mine, "fourth words")).status).toBe(200);
    expect(db.edits).toEqual([]);
  });

  it("is read by the owner and by a moderator, with each earlier text and when it was replaced", async () => {
    report(mine);
    await edit("guest", mine, "second words");
    for (const reader of ["owner", "mod"]) {
      const { status, body } = await trail(reader, mine);
      expect(status).toBe(200);
      expect(body.edits).toEqual([{ id: expect.any(String), content: "first words", replacedAt: expect.any(String) }]);
    }
    // Nothing else about the report or the person is in it
    expect(JSON.stringify((await trail("owner", mine)).body)).not.toMatch(/guest|report|email/);
  });

  it("is empty for a message that was never edited under a report", async () => {
    expect(await trail("owner", mine)).toEqual({ status: 200, body: { edits: [] } });
  });

  it("is not read by a guest, by the person who wrote the message, by someone outside the server or from another channel: 404 to all", async () => {
    report(mine);
    await edit("guest", mine, "second words");
    for (const reader of ["guest", "guest2", "outsider"]) expect((await trail(reader, mine)).status).toBe(404);
    expect((await trail("owner", mine, "c-other")).status).toBe(404);
    expect((await trail("owner", "no-such-message")).status).toBe(404);
    // A moderator who wrote the reported message is the person reported: they do not read it either
    const modsOwn = db.post("c1", "mod", "mod words").id;
    report(modsOwn);
    await edit("mod", modsOwn, "mod words, edited");
    expect(db.edits).toHaveLength(2);
    expect((await trail("mod", modsOwn)).status).toBe(404);
    expect((await trail("owner", modsOwn)).status).toBe(200);
  });
});

describe("a repeated client id", () => {
  const clientId = "11111111-1111-4111-8111-111111111111";

  it("answers the author who repeats it with the same content with the stored message, 201, and stores one", async () => {
    const first = await send("guest", clientId, "once");
    expect(first.status).toBe(201);
    const again = await send("guest", clientId, "once");
    expect(again.status).toBe(201);
    expect((await again.json()).id).toBe((await first.json()).id);
    expect(db.messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
  });

  it("answers 409 to a different person who sends the same client id and the same content, and shows them nothing of the message", async () => {
    const first = await (await send("guest", clientId, "once")).json();
    const other = await send("guest2", clientId, "once");
    expect(other.status).toBe(409);
    const body = await other.json();
    expect(JSON.stringify(body)).not.toContain(first.id);
    expect(body).toEqual({ error: "Duplicate clientId with different content/sequence" });
    expect(db.messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
  });

  it("answers the same 409 to a different person whatever they send, and to the author who changes the content", async () => {
    await send("guest", clientId, "once");
    expect((await send("guest2", clientId, "something else")).status).toBe(409);
    expect((await send("guest", clientId, "something else")).status).toBe(409);
  });
});
