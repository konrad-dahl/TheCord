// @vitest-environment node
// The limits at the routes, over the in-memory database of the social routes with the real rbac.ts under them: 20
// messages in one second from one person are answered 429 past the tenth, with Retry-After and a JSON error, and the
// same person's normal use is never refused; reactions have their own wider count; a sixth stream to one server closes
// the person's oldest; the caps on owned servers and on channels of a server answer a JSON error and write nothing.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CHANNELS_PER_SERVER, MAX_OWNED_SERVERS, MAX_STREAMS_PER_SERVER, MESSAGE_RATE, REACTION_RATE } from "@/lib/limits";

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

import { POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { POST as REACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { POST as CREATE_SERVER } from "@/app/api/servers/route";
import { POST as CREATE_CHANNEL } from "@/app/api/servers/[id]/channels/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, body: unknown) =>
  new NextRequest("http://localhost/api", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const send = (content = "hi") =>
  SEND(json("POST", { clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1 }), ctx({ id: "s1", channelId: "c1" }));

let target: string;
beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  target = db.post("c1", "alice", "first").id;
  session.userId = "alice";
});

describe("messages", () => {
  it("answers 429 with Retry-After and a JSON error to the messages past the limit, when 20 come in one second", async () => {
    const answers = [];
    for (let i = 0; i < 20; i++) answers.push(await send(`m${i}`));
    expect(answers.filter((r) => r.status === 201)).toHaveLength(MESSAGE_RATE.max);
    const refused = answers.filter((r) => r.status === 429);
    expect(refused).toHaveLength(20 - MESSAGE_RATE.max);
    const retry = Number(refused[0].headers.get("Retry-After"));
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(MESSAGE_RATE.windowMs / 1000);
    expect(refused[0].headers.get("content-type")).toContain("application/json");
    expect(await refused[0].json()).toMatchObject({ error: expect.any(String) });
    expect(db.messages.filter((m) => m.content.startsWith("m"))).toHaveLength(MESSAGE_RATE.max);
  });

  it("does not stop a person who types and reacts at a normal pace", async () => {
    for (let i = 0; i < 6; i++) {
      expect((await send(`line ${i}`)).status).toBe(201);
      expect((await REACT(json("POST", { emoji: ["👍", "❤️", "😂", "🎉", "👀", "🙏"][i] }), ctx({ id: "s1", channelId: "c1", messageId: target }))).status).toBe(201);
    }
  });
});

describe("reactions", () => {
  it("are counted apart from messages, and wider", async () => {
    const react = (emoji: string) => REACT(json("POST", { emoji }), ctx({ id: "s1", channelId: "c1", messageId: target }));
    for (let i = 0; i < REACTION_RATE.max; i++) expect((await react("👍")).status).toBeLessThan(300);
    const refused = await react("👍");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBeTruthy();
    expect((await send()).status).toBe(201);
  });
});

describe("streams", () => {
  it("closes the oldest stream of a person to a server when a sixth opens", async () => {
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    for (let i = 0; i <= MAX_STREAMS_PER_SERVER; i++) {
      const abort = new AbortController();
      const response = await STREAM(new NextRequest("http://localhost/api/servers/s1/stream", { signal: abort.signal }), ctx({ id: "s1" }));
      expect(response.status).toBe(200);
      readers.push(response.body!.getReader());
    }
    // Read to the end of the oldest: it was closed, after the one event that tells its tab not to reconnect. The others are still open and hold more than their first frames.
    const decoder = new TextDecoder();
    let text = "";
    const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return true;
        text += decoder.decode(value);
      }
    };
    expect(await drain(readers[0])).toBe(true);
    expect(text.match(/event: stream\.superseded/g)).toHaveLength(1);
    expect(text.trimEnd().endsWith('data: {"type":"stream.superseded"}')).toBe(true);
    text = "";
    for (const reader of readers.slice(1)) {
      const raced = await Promise.race([drain(reader), new Promise((resolve) => setTimeout(() => resolve("open"), 50))]);
      expect(raced).toBe("open");
      expect(text).not.toContain("stream.superseded");
      await reader.cancel();
    }
  });
});

describe("caps", () => {
  it("refuses the server past the cap a person may own, with a JSON error, and writes none", async () => {
    Object.assign(db.prisma.server, {
      count: vi.fn(async () => MAX_OWNED_SERVERS),
      create: vi.fn(),
    });
    const res = await CREATE_SERVER(json("POST", { name: "One more", isRestricted: false }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.stringContaining(String(MAX_OWNED_SERVERS)) });
    expect(db.prisma.server.create).not.toHaveBeenCalled();
  });

  it("refuses the channel past the cap of a server, with a JSON error, and writes none", async () => {
    Object.assign(db.prisma.channel, {
      count: vi.fn(async () => MAX_CHANNELS_PER_SERVER),
      aggregate: vi.fn(async () => ({ _max: { position: MAX_CHANNELS_PER_SERVER - 1 } })),
      create: vi.fn(),
    });
    const res = await CREATE_CHANNEL(json("POST", { name: "one-more" }), ctx({ id: "s1" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.stringContaining(String(MAX_CHANNELS_PER_SERVER)) });
    expect(db.prisma.channel.create).not.toHaveBeenCalled();
  });
});
