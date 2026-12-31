// @vitest-environment node
// The limits at the routes, over the in-memory database of the social routes with the real rbac.ts under them: a
// sixth stream to one server closes
// the person's oldest; the caps on owned servers and on channels of a server answer a JSON error and write nothing.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CHANNELS_PER_SERVER, MAX_OWNED_SERVERS, MAX_STREAMS_PER_SERVER } from "@/lib/limits";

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

import { POST as CREATE_SERVER } from "@/app/api/servers/route";
import { POST as CREATE_CHANNEL } from "@/app/api/servers/[id]/channels/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, body: unknown) =>
  new NextRequest("http://localhost/api", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  session.userId = "alice";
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
