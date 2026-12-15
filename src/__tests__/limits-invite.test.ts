// @vitest-environment node
// Redeeming an invite is limited per person: the join button JOIN_RATE times in a window (counted in the database, a wrong token
// included), and the preview PREVIEW_RATE times in a minute (counted in memory). The routes are the real ones with the real
// counters under them, over the in-memory invite database.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOIN_RATE, PREVIEW_RATE, resetLimits } from "@/lib/limits";

const { db, counters, session } = await vi.hoisted(async () => {
  const { createFakeInvites } = await import("./fake-invites-db");
  const { createRateCounters } = await import("./fake-rate-counters");
  return { db: createFakeInvites(), counters: createRateCounters(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", async () => {
  const { withRateCounters } = await import("./fake-rate-counters");
  return { prisma: withRateCounters(db.prisma, counters) };
});
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.state.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { POST as JOIN } from "@/app/api/servers/join/route";
import { POST as PREVIEW } from "@/app/api/invites/preview/route";

const TOKEN = "Yc5JfA8uQeAbCdEfGhIjKlMn";
const WRONG = "Zz5JfA8uQeAbCdEfGhIjKlMn";

const post = (route: typeof JOIN, token: string, headers: Record<string, string> = {}) =>
  route(
    new NextRequest("http://localhost/api", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost", ...headers },
      body: JSON.stringify({ token }),
    }),
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  db.reset();
  counters.rows.length = 0;
  resetLimits();
  for (const id of ["alice", "eve", "fay"]) db.addUser(id);
  db.addServer("s1");
  db.join("alice", "s1", "OWNER");
  db.invite(TOKEN, "s1");
  session.userId = "eve";
});
afterEach(() => vi.useRealTimers());

describe("the join button", () => {
  it("answers 429 with Retry-After past the limit, wrong tokens counted, and adds nobody for that press", async () => {
    for (let i = 0; i < JOIN_RATE.max; i++) expect((await (await post(JOIN, WRONG)).json()).outcome).toBe("invalid");
    const refused = await post(JOIN, TOKEN);
    expect(refused.status).toBe(429);
    const seconds = Number(refused.headers.get("Retry-After"));
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(JOIN_RATE.windowMs / 1000);
    expect(await refused.json()).toMatchObject({ error: expect.any(String), retryAfter: seconds });
    expect(db.state.members.some((m) => m.userId === "eve")).toBe(false);
    expect(db.state.invites[0].uses).toBe(0);
  });

  it("joins inside the limit", async () => {
    const res = await post(JOIN, TOKEN);
    expect(await res.json()).toEqual({ outcome: "joined", serverId: "s1" });
  });

  it("counts each person apart, and a signed-out press is not counted", async () => {
    session.userId = null;
    for (let i = 0; i < JOIN_RATE.max + 3; i++) expect((await post(JOIN, TOKEN)).status).toBe(401);
    expect(counters.rows).toEqual([]);
    session.userId = "eve";
    for (let i = 0; i < JOIN_RATE.max; i++) await post(JOIN, WRONG);
    expect((await post(JOIN, TOKEN)).status).toBe(429);
    session.userId = "fay";
    expect((await post(JOIN, TOKEN)).status).toBe(200);
  });

  it("lets the person press again when the window has passed", async () => {
    for (let i = 0; i < JOIN_RATE.max; i++) await post(JOIN, WRONG);
    expect((await post(JOIN, TOKEN)).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z").getTime() + JOIN_RATE.windowMs);
    expect((await post(JOIN, TOKEN)).status).toBe(200);
  });

  it("refuses a request from another site", async () => {
    const res = await post(JOIN, TOKEN, { origin: "https://evil.example", host: "thecord.konradsystems.se" });
    expect(res.status).toBe(403);
    expect(db.state.members.some((m) => m.userId === "eve")).toBe(false);
  });
});

describe("the preview", () => {
  it("answers 429 past PREVIEW_RATE guesses in a minute and again after it", async () => {
    for (let i = 0; i < PREVIEW_RATE.max; i++) expect((await (await post(PREVIEW, WRONG)).json()).state).toBe("invalid");
    const refused = await post(PREVIEW, TOKEN);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z").getTime() + PREVIEW_RATE.windowMs);
    expect((await (await post(PREVIEW, TOKEN)).json()).state).toBe("ok");
  });

  it("counts each person apart and writes nothing", async () => {
    for (let i = 0; i < PREVIEW_RATE.max; i++) await post(PREVIEW, WRONG);
    session.userId = "fay";
    expect((await post(PREVIEW, TOKEN)).status).toBe(200);
    expect(db.state.invites[0].uses).toBe(0);
    expect(db.state.members.some((m) => m.userId === "fay")).toBe(false);
  });
});
