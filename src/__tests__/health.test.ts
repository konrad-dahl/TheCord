// @vitest-environment node
// GET /api/health says up or down and nothing else, and asks Clerk at most once in 30 seconds however often it is called.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { health, query } = vi.hoisted(() => ({ health: vi.fn(), query: vi.fn() }));
vi.mock("@/lib/auth", () => ({ appAuth: { health } }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: query } }));

import { GET } from "@/app/api/health/route";
import { DATABASE_TIMEOUT_MS, HEALTH_CACHE_MS, resetHealth } from "@/lib/health";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  resetHealth();
  health.mockReset();
  health.mockResolvedValue({ ok: true, ms: 12, mode: "clerk" });
  query.mockReset();
  query.mockResolvedValue([{ "?column?": 1 }]);
});
afterEach(() => vi.useRealTimers());

describe("GET /api/health", () => {
  it("answers 200 and { status: up } and nothing else: not the mode, the delay or the host", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "up" });
  });

  it("answers 503 and { status: down } when sign-in is not reachable, with no reason", async () => {
    health.mockResolvedValue({ ok: false, ms: 3000, mode: "clerk", error: "getaddrinfo ENOTFOUND clerk.konradsystems.se" });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "down" });
  });

  it("answers down, and does not leak the error, when the check itself throws (a configuration error)", async () => {
    health.mockRejectedValue(new Error("CLERK_SECRET_KEY is not set"));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toBe('{"status":"down"}');
  });

  it("answers down when the database refuses a query, and does not leak why", async () => {
    query.mockRejectedValue(new Error("password authentication failed for user thecord"));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toBe('{"status":"down"}');
  });

  it("answers down when the database does not answer in time", async () => {
    vi.useFakeTimers();
    query.mockReturnValue(new Promise(() => {}));
    const pending = GET();
    await vi.advanceTimersByTimeAsync(DATABASE_TIMEOUT_MS);
    expect((await pending).status).toBe(503);
  });

  it("calls Clerk once for any number of requests within 30 seconds", async () => {
    for (let i = 0; i < 50; i++) expect((await GET()).status).toBe(200);
    expect(health).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + HEALTH_CACHE_MS - 1);
    await GET();
    expect(health).toHaveBeenCalledTimes(1);
  });

  it("asks again after 30 seconds, and a down is kept for as long as an up", async () => {
    await GET();
    health.mockResolvedValue({ ok: false, ms: 1, mode: "clerk" });
    vi.setSystemTime(Date.now() + HEALTH_CACHE_MS);
    expect((await GET()).status).toBe(503);
    expect(health).toHaveBeenCalledTimes(2);
    health.mockResolvedValue({ ok: true, ms: 1, mode: "clerk" });
    for (let i = 0; i < 5; i++) expect((await GET()).status).toBe(503);
    expect(health).toHaveBeenCalledTimes(2);
  });

  it("shares one check between requests that arrive while it is running", async () => {
    let finish: (value: { ok: boolean }) => void = () => {};
    health.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const pending = [GET(), GET(), GET()];
    finish({ ok: true });
    expect((await Promise.all(pending)).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(health).toHaveBeenCalledTimes(1);
  });
});
