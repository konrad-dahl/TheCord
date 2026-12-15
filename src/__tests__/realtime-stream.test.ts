// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { publish, type RealtimeEvent } from "@/lib/realtime/bus";

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// getAcceptedUser is the terms gate over getAuthenticatedUser; these tests are about the stream behind it, so it lets the mocked user through.
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return { getAuthenticatedUser, getAcceptedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }), };
});
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn() }));

import { getAuthenticatedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { GET } from "@/app/api/servers/[id]/stream/route";

const mockedUser = vi.mocked(getAuthenticatedUser);
const mockedMember = vi.mocked(getServerMember);

const alice = { id: "user-alice" };
const decoder = new TextDecoder();

/** The bus's subscribers, read from where the bus keeps them. */
function subscriberCount(serverId: string): number {
  const held = (globalThis as unknown as { thecordRealtimeBus?: Map<string, Set<unknown>> }).thecordRealtimeBus;
  return held?.get(serverId)?.size ?? 0;
}

function openStream(serverId = "server-a") {
  const abort = new AbortController();
  const request = new NextRequest(`http://localhost/api/servers/${serverId}/stream`, { signal: abort.signal });
  return { abort, response: GET(request, { params: Promise.resolve({ id: serverId }) }) };
}

async function read(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string | null> {
  const { value, done } = await reader.read();
  return done ? null : decoder.decode(value);
}

const created: RealtimeEvent = {
  type: "message.created",
  message: {
    id: "m1",
    clientId: "c1",
    content: "hello",
    status: "SENT",
    sentAt: "2026-12-14T10:00:00.000Z",
    sequence: 1,
    serverId: "server-a",
    createdAt: "2026-12-14T10:00:00.000Z",
    member: { id: "member-bob", role: "GUEST", user: { id: "user-bob", name: "Bob" } },
  },
  audience: null,
};

describe("GET /api/servers/[id]/stream", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedUser.mockResolvedValue(alice as never);
    mockedMember.mockResolvedValue({ id: "member-alice" } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers 401 without a signed-in user", async () => {
    mockedUser.mockResolvedValue(null);
    const response = await openStream().response;
    expect(response.status).toBe(401);
  });

  it("answers 403 to someone who is not a member, and keeps no subscription", async () => {
    mockedMember.mockResolvedValue(null);
    const response = await openStream().response;
    expect(response.status).toBe(403);
    expect(subscriberCount("server-a")).toBe(0);
  });

  it("keeps no subscription when the membership check fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockedMember.mockRejectedValue(new Error("database down"));
    const response = await openStream().response;
    expect(response.status).toBe(500);
    expect(subscriberCount("server-a")).toBe(0);
  });

  it("is an event stream that nothing may buffer, cache or transform", async () => {
    const { abort, response } = openStream();
    const res = await response;

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    abort.abort();
  });

  it("sends the first bytes at once, so the client's open does not wait for an event", async () => {
    const { abort, response } = openStream();
    const reader = (await response).body!.getReader();

    const first = await read(reader);
    expect(first).toContain("retry: 3000");
    expect(first).toContain(": connected");
    abort.abort();
  });

  it("forwards a published event as a named server-sent event", async () => {
    const { abort, response } = openStream();
    const reader = (await response).body!.getReader();
    await read(reader);

    publish("server-a", created);

    const frame = await read(reader);
    // The audience decides who is sent the event and is not on the wire
    const { audience, ...onTheWire } = created as Extract<RealtimeEvent, { audience: unknown }>;
    void audience;
    expect(frame).toBe(`event: message.created\ndata: ${JSON.stringify(onTheWire)}\n\n`);
    abort.abort();
  });

  it("does not forward the events of another server", async () => {
    const { abort, response } = openStream("server-a");
    const reader = (await response).body!.getReader();
    await read(reader);

    publish("server-b", { ...created, type: "message.deleted" });
    publish("server-a", created);

    // The first frame to arrive is the one for this server: the other server's event never was queued.
    expect(await read(reader)).toContain("event: message.created");
    abort.abort();
  });

  it("sends a comment heartbeat every 25 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { abort, response } = openStream();
    const reader = (await response).body!.getReader();
    await read(reader);

    vi.advanceTimersByTime(24_999);
    publish("server-a", created);
    expect(await read(reader)).toContain("event: message.created"); // nothing but the event came before 25 s

    vi.advanceTimersByTime(1);
    expect(await read(reader)).toBe(": heartbeat\n\n");
    abort.abort();
  });

  it("unsubscribes when the client goes away", async () => {
    const { abort, response } = openStream();
    const reader = (await response).body!.getReader();
    await read(reader);
    expect(subscriberCount("server-a")).toBe(1);

    abort.abort();

    expect(subscriberCount("server-a")).toBe(0);
    expect(await read(reader)).toBeNull();
  });

  it("unsubscribes when the client cancels the body", async () => {
    const { response } = openStream();
    const reader = (await response).body!.getReader();
    await read(reader);

    await reader.cancel();

    expect(subscriberCount("server-a")).toBe(0);
  });

  it("stops its heartbeat when it ends", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { abort, response } = openStream();
    await response;
    expect(vi.getTimerCount()).toBe(1);

    abort.abort();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("tells a removed member, then ends their stream", async () => {
    const { response } = openStream();
    const reader = (await response).body!.getReader();
    await read(reader);

    publish("server-a", { type: "member.removed", userId: alice.id, memberId: "member-alice" });

    expect(await read(reader)).toContain("event: member.removed");
    expect(await read(reader)).toBeNull();
    expect(subscriberCount("server-a")).toBe(0);
  });

  it("keeps the stream of everyone else when another member is removed", async () => {
    const { abort, response } = openStream();
    const reader = (await response).body!.getReader();
    await read(reader);

    publish("server-a", { type: "member.removed", userId: "user-bob", memberId: "member-bob" });
    publish("server-a", created);

    expect(await read(reader)).toContain('"userId":"user-bob"');
    expect(await read(reader)).toContain("event: message.created");
    expect(subscriberCount("server-a")).toBe(1);
    abort.abort();
  });

  it("ends the stream of a member removed while the stream was opening", async () => {
    // The kick lands after the user is authenticated and before the first byte leaves.
    mockedMember.mockImplementation(async () => {
      publish("server-a", { type: "member.removed", userId: alice.id, memberId: "member-alice" });
      return { id: "member-alice" } as never;
    });

    const reader = (await openStream().response).body!.getReader();

    expect(await read(reader)).toContain("retry: 3000");
    expect(await read(reader)).toContain("event: member.removed");
    expect(await read(reader)).toBeNull();
    expect(subscriberCount("server-a")).toBe(0);
  });

  it("closes a stream whose client has stopped reading, so events never pile up", async () => {
    const { response } = openStream();
    const res = await response; // never read: every event queues up

    for (let i = 0; i < 400; i++) publish("server-a", created);

    expect(subscriberCount("server-a")).toBe(0);
    await res.body!.cancel();
  });
});
