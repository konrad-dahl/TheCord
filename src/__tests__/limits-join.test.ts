// @vitest-environment node
// Joining a server through an invite is limited per person: JOIN_RATE presses of the join button in a window, counted in the
// database, a wrong code included. The route is the real one with the real counter under it.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOIN_RATE } from "@/lib/limits";
import { TERMS_VERSION } from "@/lib/terms";

const { counters, session } = await vi.hoisted(async () => {
  const { createRateCounters } = await import("./fake-rate-counters");
  return { counters: createRateCounters(), session: { person: null as { id: string } | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: session.person, refusal: null }),
}));
vi.mock("@/lib/prisma", async () => {
  const { withRateCounters } = await import("./fake-rate-counters");
  return {
    prisma: withRateCounters(
      {
        server: { findUnique: vi.fn(async ({ where }: { where: { inviteCode: string } }) => (where.inviteCode === "abc123xyz9" ? { id: "s1" } : null)) },
        member: { findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})) },
        ban: { findUnique: vi.fn(async () => null) },
      },
      counters,
    ),
  };
});

import { prisma } from "@/lib/prisma";
import { POST as JOIN } from "@/app/api/servers/join/route";

const press = (code = "abc123xyz9", lang = "en", headers: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("lang", lang);
  form.set("code", code);
  return JOIN(new NextRequest("http://localhost/api/servers/join", { method: "POST", body: form, headers: { origin: "http://localhost", ...headers } }));
};

beforeEach(() => {
  vi.clearAllMocks();
  counters.rows.length = 0;
  session.person = { id: "u-eve", termsVersion: TERMS_VERSION } as never;
});
afterEach(() => vi.useRealTimers());

describe("the join button", () => {
  it("answers 429 with Retry-After and a JSON error past the limit, and adds nobody for that press", async () => {
    // A code that is no server's counts too: it is how a code would be tried
    for (let i = 0; i < JOIN_RATE.max; i++) expect((await press("nope-nope")).status).toBe(303);
    const refused = await press();
    expect(refused.status).toBe(429);
    const seconds = Number(refused.headers.get("Retry-After"));
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(JOIN_RATE.windowMs / 1000);
    expect(await refused.json()).toMatchObject({ error: expect.any(String), retryAfter: seconds });
    expect(prisma.member.create).not.toHaveBeenCalled();
  });

  it("opens the server with a 303 inside the limit", async () => {
    const res = await press();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/en/servers/s1");
    expect(prisma.member.create).toHaveBeenCalledWith({ data: { userId: "u-eve", serverId: "s1", role: "GUEST" } });
  });

  it("counts each person apart, and a signed-out press is not counted", async () => {
    session.person = null;
    for (let i = 0; i < JOIN_RATE.max + 3; i++) expect((await press()).status).toBe(303);
    expect(counters.rows).toEqual([]);
    session.person = { id: "u-eve", termsVersion: TERMS_VERSION } as never;
    for (let i = 0; i < JOIN_RATE.max; i++) await press();
    expect((await press()).status).toBe(429);
    session.person = { id: "u-fay", termsVersion: TERMS_VERSION } as never;
    expect((await press()).status).toBe(303);
  });

  it("lets the person press again when the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    for (let i = 0; i < JOIN_RATE.max; i++) await press();
    expect((await press()).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z").getTime() + JOIN_RATE.windowMs);
    expect((await press()).status).toBe(303);
  });

  it("refuses a form posted from another site", async () => {
    const res = await press("abc123xyz9", "en", { origin: "https://evil.example", host: "thecord.konradsystems.se" });
    expect(res.status).toBe(403);
    expect(prisma.member.create).not.toHaveBeenCalled();
    const own = await press("abc123xyz9", "en", { origin: "https://thecord.konradsystems.se", host: "thecord.konradsystems.se" });
    expect(own.status).toBe(303);
  });
});
