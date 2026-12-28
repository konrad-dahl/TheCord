// @vitest-environment node
// The data export asks for a proof of the second factor younger than ten minutes, as the deletions do: the file holds
// everything the person wrote, so a session that was left open is not enough to take it. The route, the gate, the signed
// proof and the hourly counter are the real ones; the Clerk session and the database are stood in for.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPORT_RATE } from "@/lib/limits";
import { signProof, type Proof } from "@/lib/second-factor/proof";

const { db, counters, session, events } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  const { createRateCounters } = await import("./fake-rate-counters");
  return {
    db: createFakeFilesDb(),
    counters: createRateCounters(),
    session: { act: null as unknown },
    events: [] as string[],
  };
});

vi.mock("next/headers", () => ({ cookies: async () => ({ set: () => {} }) }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ sessionId: "sess_1", sessionClaims: session.act ? { act: session.act } : {} }),
}));
vi.mock("@/lib/auth", () => ({
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === "alice") ?? null, refusal: null }),
}));
vi.mock("@/lib/security-events", () => ({
  recordSecurityEvent: async (_userId: string, kind: string) => void events.push(kind),
  listSecurityEvents: async () => [],
}));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-rate-counters")).withRateCounters(db.prisma, counters) }));

import { GET as EXPORT } from "@/app/api/user/export/route";

const NOW = new Date("2026-12-28T12:00:00Z").getTime();
const MIN = 60_000;

/** The export as a browser asks for it, with a proof that was given `age` ago and renewed just now. */
function exportWith(age: number | null) {
  const proof: Proof = { userId: "alice", sessionId: "sess_1", verifiedAt: NOW - (age ?? 0), renewedAt: NOW };
  const headers: Record<string, string> = age === null ? {} : { cookie: `thecord_2fa=${signProof(proof)}` };
  return EXPORT(new NextRequest("http://localhost/api/user/export", { headers }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("NEXT_PUBLIC_AUTH_MODE", "clerk");
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 5).toString("base64"));
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  counters.rows.length = 0;
  events.length = 0;
  session.act = null;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GET /api/user/export", () => {
  it.each([
    ["ten minutes old", 10 * MIN],
    ["hours old, on a cookie renewed just now", 3 * 60 * MIN],
    ["missing", null],
  ])("is refused when the proof is %s, before anything is read, counted or logged", async (_name, age) => {
    const response = await exportWith(age);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "reverification_required" });
    expect(db.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(counters.rows).toEqual([]);
    expect(events).toEqual([]);
  });

  it("gives the file to a proof younger than ten minutes and logs the step-up then", async () => {
    const response = await exportWith(10 * MIN - 1000);
    expect(response.status).toBe(200);
    expect((await response.json()).user.id).toBe("alice");
    expect(events).toEqual(["STEP_UP_USED"]);
  });

  it("does not spend the hour's exports on refused requests", async () => {
    for (let i = 0; i < EXPORT_RATE.max + 1; i++) expect((await exportWith(60 * MIN)).status).toBe(403);
    expect((await exportWith(0)).status).toBe(200);
  });

  it("is refused to an impersonated session, however fresh its proof", async () => {
    session.act = { sub: "user_support" };
    const response = await exportWith(0);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "impersonation_refused" });
    expect(db.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});
