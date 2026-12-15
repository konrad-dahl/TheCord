// @vitest-environment node
// POST /api/waitlist, the closed beta's newsletter sign-up, on the real route over an in-memory table and the real stored counter.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { counters, rows } = await vi.hoisted(async () => {
  const { createRateCounters } = await import("./fake-rate-counters");
  return { counters: createRateCounters(), rows: [] as { id: string; email: string; lang: string; consentVersion: string; createdAt: Date }[] };
});

vi.mock("@/lib/prisma", async () => {
  const { withRateCounters } = await import("./fake-rate-counters");
  const waitlistSignup = {
    // The real table has a unique key on the address: an upsert with an empty update leaves the first row as it was
    upsert: vi.fn(async ({ where, create }: { where: { email: string }; create: { email: string; lang: string; consentVersion: string } }) => {
      const found = rows.find((r) => r.email === where.email);
      if (found) return found;
      const made = { id: `w${rows.length + 1}`, ...create, createdAt: new Date() };
      rows.push(made);
      return made;
    }),
  };
  return { prisma: withRateCounters({ waitlistSignup }, counters) };
});
vi.mock("next/headers", () => ({ headers: async () => currentHeaders }));

import { POST } from "@/app/api/waitlist/route";
import { WAITLIST_CONSENT_VERSION, WAITLIST_RATE } from "@/lib/beta";
import { prisma } from "@/lib/prisma";

let currentHeaders = new Headers();

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const all = { origin: "http://localhost:3000", "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...headers };
  currentHeaders = new Headers(all);
  return POST(new NextRequest("http://localhost:3000/api/waitlist", { method: "POST", headers: all, body: typeof body === "string" ? body : JSON.stringify(body) }));
}
const good = { email: "Anna.Lind@Example.SE", lang: "sv", consent: true };

beforeEach(() => {
  rows.length = 0;
  counters.callerRows.length = 0;
  vi.clearAllMocks();
});

describe("a sign-up", () => {
  it("stores the address in lower case with the language, the time and the version of the consent text, and answers 200", async () => {
    const response = await post({ ...good, email: "  Anna.Lind@Example.SE " });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: "anna.lind@example.se", lang: "sv", consentVersion: WAITLIST_CONSENT_VERSION });
    expect(Math.abs(rows[0].createdAt.getTime() - Date.now())).toBeLessThan(5000);
  });

  it("stores English as en", async () => {
    await post({ ...good, lang: "en" });
    expect(rows[0].lang).toBe("en");
  });

  it("answers the same for an address that is there already, in any case, and keeps the first row as it was", async () => {
    const first = await post(good);
    const again = await post({ ...good, email: "ANNA.LIND@example.se", lang: "en" });
    expect(again.status).toBe(first.status);
    expect(await again.json()).toEqual(await first.json());
    expect(rows).toHaveLength(1);
    expect(rows[0].lang).toBe("sv");
  });

  it("sets no cookie, and sends no mail", async () => {
    const response = await post(good);
    expect(response.headers.get("set-cookie")).toBeNull();
    const source = readFileSync(join(__dirname, "../app/api/waitlist/route.ts"), "utf8");
    expect(source).not.toMatch(/nodemailer|smtp|sendMail|resend|sendgrid|fetch\(/i);
    expect(source).not.toMatch(/cookies\(|set-cookie/i);
  });

  it("reads no session: a signed-in person and a visitor are the same to it", () => {
    const source = readFileSync(join(__dirname, "../app/api/waitlist/route.ts"), "utf8");
    expect(source).not.toMatch(/get(Accepted|Verified|Factor|Authenticated)User\(|@clerk/);
  });
});

describe("what it refuses", () => {
  it.each([
    ["no address", { lang: "sv", consent: true }],
    ["an empty address", { ...good, email: "" }],
    ["a word", { ...good, email: "anna" }],
    ["no domain dot", { ...good, email: "anna@example" }],
    ["two @", { ...good, email: "a@b@example.se" }],
    ["a space inside", { ...good, email: "an na@example.se" }],
    ["an angle bracket", { ...good, email: "<a>@example.se" }],
    ["a list of two", { ...good, email: "a@example.se, b@example.se" }],
    ["a number", { ...good, email: 5 }],
    ["an address over 254 characters", { ...good, email: "a".repeat(250) + "@example.se" }],
    ["no consent", { email: good.email, lang: "sv" }],
    ["consent false", { ...good, consent: false }],
    ["consent as text", { ...good, consent: "true" }],
    ["a language that is not offered", { ...good, lang: "de" }],
    ["no language", { email: good.email, consent: true }],
  ])("%s is 400 and stores nothing", async (_name, body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(typeof (await response.json()).error).toBe("string");
    expect(rows).toHaveLength(0);
  });

  it("answers 400 to a body that is not JSON, and 403 to a request from another origin", async () => {
    expect((await post("not json")).status).toBe(400);
    const other = await post(good, { origin: "https://evil.example" });
    expect(other.status).toBe(403);
    expect(rows).toHaveLength(0);
  });
});

describe("the honeypot", () => {
  it.each(["https://spam.example", "x", 1, true, ["a"]])("a request whose hidden field holds %j is thanked as a real one and stored nowhere", async (value) => {
    const response = await post({ ...good, website: value });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(rows).toHaveLength(0);
    expect(prisma.waitlistSignup.upsert).not.toHaveBeenCalled();
  });

  it("an empty hidden field is what a person sends, and is stored", async () => {
    expect((await post({ ...good, website: "" })).status).toBe(200);
    expect(rows).toHaveLength(1);
  });
});

describe("the rate limit", () => {
  it("lets a caller sign up WAITLIST_RATE.max times in the window and answers the next 429 with Retry-After", async () => {
    for (let i = 0; i < WAITLIST_RATE.max; i++) expect((await post({ ...good, email: `p${i}@example.se` })).status).toBe(200);
    const refused = await post({ ...good, email: "late@example.se" });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await refused.json()).retryAfter).toBeGreaterThan(0);
    expect(rows.map((r) => r.email)).not.toContain("late@example.se");
  });

  it("counts a caller apart from another, and keeps no address: only a hash", async () => {
    for (let i = 0; i < WAITLIST_RATE.max + 1; i++) await post({ ...good, email: `p${i}@example.se` });
    expect((await post({ ...good, email: "other@example.se" }, { "x-forwarded-for": "198.51.100.9" })).status).toBe(200);
    expect(counters.callerRows).toHaveLength(2);
    for (const row of counters.callerRows) {
      expect(row.userId).toMatch(/^caller:[0-9a-f]{32}$/);
      expect(row.bucket).toBe("waitlist");
    }
    expect(JSON.stringify(counters.callerRows)).not.toMatch(/203\.0\.113|198\.51\.100/);
  });

  it("is counted in the database, in CallerRateCounter, and not in the memory of the process", () => {
    const source = readFileSync(join(__dirname, "../app/api/waitlist/route.ts"), "utf8");
    expect(source).toMatch(/callerRateRefusal\(/);
    expect(source).not.toMatch(/takeRate\(|rateRefusal\(/);
  });
});
