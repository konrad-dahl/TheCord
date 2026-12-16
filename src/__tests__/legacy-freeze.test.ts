// @vitest-environment node
// A server that is switched to end-to-end encryption keeps its plaintext history read-only: every route that would write plaintext
// into it answers 409 `legacy_frozen`, and the ones that only take something away still work. The routes are the real ones over
// the in-memory social database; a server that is not switched is untouched by all of it.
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

import { PATCH as EDIT, DELETE as REMOVE } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { POST as REACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { PUT as PIN, DELETE as UNPIN } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/pin/route";
import { POST as UPLOAD } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/api", { method, headers: { "content-type": "application/json", origin: "http://localhost" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

let mine: string;
const as = (userId: string) => void (session.userId = userId);
const at = (serverId = "s1", channelId = "c1") => ({ id: serverId, channelId });

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.moderation.reports.length = 0;
  for (const id of ["owner", "guest"]) db.addUser(id, id);
  db.addServer("s1", "owner");
  db.addServer("s2", "owner");
  db.addChannel("c1", "s1");
  db.addChannel("c2", "s2");
  db.join("owner", "s1", "OWNER");
  db.join("guest", "s1", "GUEST");
  db.join("owner", "s2", "OWNER");
  db.join("guest", "s2", "GUEST");
  mine = db.post("c1", "guest", "first words").id;
});

const frozen = () => void (db.servers.find((s) => s.id === "s1")!.e2eeEnabledAt = new Date());

describe("a switched server", () => {
  it("refuses a new message, an edit, a reaction, a pin and a file with 409 legacy_frozen, and changes nothing", async () => {
    frozen();
    as("guest");
    const sent = await SEND(json("POST", { clientId: crypto.randomUUID(), content: "new", sentAt: new Date().toISOString(), sequence: 1 }), ctx(at()));
    expect([sent.status, (await sent.json()).error]).toEqual([409, "legacy_frozen"]);
    const edited = await EDIT(json("PATCH", { content: "rewritten" }), ctx({ ...at(), messageId: mine }));
    expect([edited.status, (await edited.json()).error]).toEqual([409, "legacy_frozen"]);
    const reacted = await REACT(json("POST", { emoji: "👍" }), ctx({ ...at(), messageId: mine }));
    expect([reacted.status, (await reacted.json()).error]).toEqual([409, "legacy_frozen"]);
    const upload = await UPLOAD(new NextRequest("http://localhost/api", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/octet-stream" }, body: "bytes" }), ctx(at()));
    expect([upload.status, (await upload.json()).error]).toEqual([409, "legacy_frozen"]);
    as("owner");
    const pinned = await PIN(json("PUT"), ctx({ ...at(), messageId: mine }));
    expect([pinned.status, (await pinned.json()).error]).toEqual([409, "legacy_frozen"]);

    expect(db.messages.map((m) => [m.id, m.content, m.pinnedAt])).toEqual([[mine, "first words", null]]);
    expect(db.reactions).toHaveLength(0);
  });

  it("still lets a message be deleted and a pin lifted, which only take something away", async () => {
    db.messages.find((m) => m.id === mine)!.pinnedAt = new Date();
    frozen();
    as("owner");
    expect((await UNPIN(json("DELETE"), ctx({ ...at(), messageId: mine }))).status).toBe(200);
    as("guest");
    expect((await REMOVE(json("DELETE", {}), ctx({ ...at(), messageId: mine }))).status).toBe(200);
    expect(db.messages).toHaveLength(0);
  });
});

describe("a server that is not switched", () => {
  it("is untouched: it takes messages, edits, reactions and pins as before, also next to a switched one", async () => {
    frozen();
    as("guest");
    const other = db.post("c2", "guest", "elsewhere").id;
    const sent = await SEND(json("POST", { clientId: crypto.randomUUID(), content: "hello", sentAt: new Date().toISOString(), sequence: 1 }), ctx(at("s2", "c2")));
    expect(sent.status).toBe(201);
    expect((await EDIT(json("PATCH", { content: "edited" }), ctx({ ...at("s2", "c2"), messageId: other }))).status).toBe(200);
    expect((await REACT(json("POST", { emoji: "👍" }), ctx({ ...at("s2", "c2"), messageId: other }))).status).toBe(201);
    as("owner");
    expect((await PIN(json("PUT"), ctx({ ...at("s2", "c2"), messageId: other }))).status).toBe(200);
  });
});
