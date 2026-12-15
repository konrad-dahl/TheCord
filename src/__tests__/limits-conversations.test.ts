// @vitest-environment node
// Opening a direct message is limited per person: CONVERSATION_RATE new conversations in a window, counted in the database.
// The route is the real one, over the in-memory direct message database with the real counter under it.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_RATE } from "@/lib/limits";

const { db, counters, session } = await vi.hoisted(async () => {
  const { createFakeDirectDb } = await import("./fake-direct-db");
  const { createRateCounters } = await import("./fake-rate-counters");
  return { db: createFakeDirectDb(), counters: createRateCounters(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-rate-counters")).withRateCounters(db.prisma, counters) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));

import { POST as OPEN } from "@/app/api/conversations/route";

const open = async (userId: string, other: string) => {
  session.userId = userId;
  const res = await OPEN(
    new NextRequest("http://localhost/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: other }),
    }),
  );
  return { res, body: await res.json() };
};

const others = Array.from({ length: CONVERSATION_RATE.max + 2 }, (_, i) => `person-${i}`);

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  counters.rows.length = 0;
  db.addUser("alice", "Alice");
  db.join("alice", "s1");
  for (const id of others) {
    db.addUser(id, id);
    db.join(id, "s1");
  }
});
afterEach(() => vi.useRealTimers());

describe("opening conversations", () => {
  it("answers 429 with Retry-After and a JSON error to the opening past the limit, and writes no conversation", async () => {
    for (const id of others.slice(0, CONVERSATION_RATE.max)) expect((await open("alice", id)).res.status).toBe(201);
    const refused = await open("alice", others[CONVERSATION_RATE.max]);
    expect(refused.res.status).toBe(429);
    const seconds = Number(refused.res.headers.get("Retry-After"));
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(CONVERSATION_RATE.windowMs / 1000);
    expect(refused.body).toMatchObject({ error: expect.any(String), retryAfter: seconds });
    expect(db.conversations).toHaveLength(CONVERSATION_RATE.max);
  });

  it("counts only a new conversation: opening one the person already has is let through at the limit", async () => {
    for (const id of others.slice(0, CONVERSATION_RATE.max)) await open("alice", id);
    expect((await open("alice", others[0])).res.status).toBe(200);
    // The other person's opening of the same pair is the other person's own count
    expect((await open(others[0], "alice")).res.status).toBe(200);
  });

  it("does not count a refusal for no shared server, and counts each person apart", async () => {
    db.addUser("stranger", "Stranger");
    for (let i = 0; i < CONVERSATION_RATE.max + 3; i++) expect((await open("stranger", "alice")).res.status).toBe(403);
    for (const id of others.slice(0, CONVERSATION_RATE.max)) await open("alice", id);
    expect((await open(others[1], others[2])).res.status).toBe(201);
  });

  it("lets the person open again when the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    for (const id of others.slice(0, CONVERSATION_RATE.max)) await open("alice", id);
    expect((await open("alice", others[CONVERSATION_RATE.max])).res.status).toBe(429);
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z").getTime() + CONVERSATION_RATE.windowMs);
    expect((await open("alice", others[CONVERSATION_RATE.max])).res.status).toBe(201);
  });
});
