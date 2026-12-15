// @vitest-environment node
// The direct message routes answer 4xx with a JSON body, never 500, to input they cannot store: a body that is not
// JSON, a NUL byte, a lone surrogate, a sequence past the 32-bit integer, a limit that is not a positive whole number,
// and a message or an edit that shows nothing. Through the real routes over the in-memory database (fake-direct-db.ts).
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BROKEN_BODIES, UNSTORABLE_TEXTS, expectRefusal, type TextRoute } from "./hostile-input";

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
import { GET as LIST, POST as SEND } from "@/app/api/conversations/[id]/messages/route";
import { PATCH as EDIT } from "@/app/api/conversations/[id]/messages/[messageId]/route";
import { POST as READ } from "@/app/api/conversations/[id]/read/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const req = (method: string, body: string, url = "http://localhost/api") =>
  new NextRequest(url, { method, headers: { "content-type": "application/json" }, body: body === "" ? undefined : body });
const dm = (content: string, extra: Record<string, unknown> = {}) => ({ clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1, ...extra });

let conversationId: string;
let messageId: string;

const routes: TextRoute[] = [
  { name: "POST /api/conversations", field: "userId", valid: { userId: "bob" }, send: (b) => OPEN(req("POST", b)) },
  { name: "POST /api/conversations/[id]/messages", field: "content", valid: dm("Hello"), send: (b) => SEND(req("POST", b), ctx({ id: conversationId })) },
  { name: "PATCH /api/conversations/[id]/messages/[messageId]", field: "content", valid: { content: "Edited" }, send: (b) => EDIT(req("PATCH", b), ctx({ id: conversationId, messageId })) },
  { name: "POST /api/conversations/[id]/read", field: "upTo", valid: { upTo: "m1" }, send: (b) => READ(req("POST", b), ctx({ id: conversationId })) },
];

beforeEach(async () => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.join("alice", "s1");
  db.join("bob", "s1");
  session.userId = "alice";
  conversationId = (await (await OPEN(req("POST", JSON.stringify({ userId: "bob" })))).json()).conversation.id;
  messageId = (await (await SEND(req("POST", JSON.stringify(dm("First"))), ctx({ id: conversationId }))).json()).id;
});

describe.each(routes)("$name", (route) => {
  it.each(BROKEN_BODIES)("answers 4xx with a JSON body to %s", async (_label, body) => {
    await expectRefusal(await route.send(body));
  });

  it.each(UNSTORABLE_TEXTS)("answers 4xx with a JSON body to %s", async (_label, text) => {
    await expectRefusal(await route.send(JSON.stringify({ ...route.valid, [route.field]: text })));
  });
});

describe("a direct message", () => {
  const send = (body: Record<string, unknown>) => SEND(req("POST", JSON.stringify(body)), ctx({ id: conversationId }));

  it("refuses a sequence above the database's 32-bit integer", async () => {
    await expectRefusal(await send(dm("Hi", { sequence: 99999999999 })));
    expect(db.messages).toHaveLength(1);
    expect((await send(dm("Hi", { sequence: 2147483647 }))).status).toBe(201);
  });

  it.each(["", "   ", "​​​​", "\u0007\u0007"])("refuses a text that shows nothing: %j", async (content) => {
    await expectRefusal(await send(dm(content)));
    expect(db.messages).toHaveLength(1);
  });

  it.each(["", "   ", "​​​​", "⁠﻿"])("refuses an edit that blanks the message: %j", async (content) => {
    await expectRefusal(await EDIT(req("PATCH", JSON.stringify({ content })), ctx({ id: conversationId, messageId })));
    expect(db.messages[0].content).toBe("First");
  });

  it("stores the text cleaned", async () => {
    expect((await send(dm("  a\r\nb\u0007 "))).status).toBe(201);
    expect(db.messages.at(-1)?.content).toBe("a\nb");
  });
});

describe("the history of a conversation", () => {
  const history = (query: string) => LIST(new NextRequest(`http://localhost/api?${query}`), ctx({ id: conversationId }));

  it.each(["limit=abc", "limit=-5", "limit=0", "limit=1.5", "limit=%00", "before=%00"])("answers 4xx with a JSON body to ?%s", async (query) => {
    await expectRefusal(await history(query));
  });

  it("answers a limit that is a positive whole number", async () => {
    expect((await history("limit=1")).status).toBe(200);
    expect((await history("limit=500")).status).toBe(200);
  });
});
