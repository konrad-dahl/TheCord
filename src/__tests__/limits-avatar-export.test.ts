// @vitest-environment node
// Setting a profile picture and exporting the data are limited per person, counted in the database (AVATAR_RATE and
// EXPORT_RATE). The routes are the real ones over the in-memory file database with a real temporary folder, and the real
// counter under them. Past the limit the answer is 429 with Retry-After, before a byte of a picture is read or a row of
// the export is.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_RATE, EXPORT_RATE } from "@/lib/limits";

const { db, counters, session } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  const { createRateCounters } = await import("./fake-rate-counters");
  return { db: createFakeFilesDb(), counters: createRateCounters(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-rate-counters")).withRateCounters(db.prisma, counters) }));

import { PUT as PUT_AVATAR } from "@/app/api/user/avatar/route";
import { GET as EXPORT } from "@/app/api/user/export/route";

const PNG = Uint8Array.from({ length: 64 }, (_, i) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][i] ?? 0);
const putAvatar = () =>
  PUT_AVATAR(new NextRequest("http://localhost/api/user/avatar", { method: "PUT", body: PNG, headers: { "content-type": "image/png" } }));
const exportData = () => EXPORT(new NextRequest("http://localhost/api/user/export"));

let dir: string;
const savedDir = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-limits-"));
  process.env.UPLOADS_DIR = dir;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  db.reset();
  counters.rows.length = 0;
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  session.userId = "alice";
});
afterEach(async () => {
  vi.useRealTimers();
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

describe("setting a profile picture", () => {
  it("answers 429 with Retry-After and a JSON error past the limit, and stores nothing for that call", async () => {
    for (let i = 0; i < AVATAR_RATE.max; i++) expect((await putAvatar()).status).toBe(200);
    const filesBefore = await readdir(dir);

    const refused = await putAvatar();
    expect(refused.status).toBe(429);
    const seconds = Number(refused.headers.get("Retry-After"));
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(AVATAR_RATE.windowMs / 1000);
    expect(await refused.json()).toMatchObject({ error: expect.any(String), retryAfter: seconds });
    // The body was not read: the folder holds what it held, and the person's picture is the last one that was accepted
    expect(await readdir(dir)).toEqual(filesBefore);
  });

  it("counts each person apart, and the count of the pictures is not the count of the exports", async () => {
    for (let i = 0; i < AVATAR_RATE.max; i++) await putAvatar();
    expect((await putAvatar()).status).toBe(429);
    expect((await exportData()).status).toBe(200);
    session.userId = "bob";
    expect((await putAvatar()).status).toBe(200);
  });

  it("lets the person set a picture again when the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    for (let i = 0; i < AVATAR_RATE.max; i++) await putAvatar();
    expect((await putAvatar()).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z").getTime() + AVATAR_RATE.windowMs);
    expect((await putAvatar()).status).toBe(200);
  });
});

describe("exporting the data", () => {
  it("answers 429 with Retry-After and a JSON error past the limit, before it reads the database", async () => {
    for (let i = 0; i < EXPORT_RATE.max; i++) expect((await exportData()).status).toBe(200);
    vi.mocked(db.prisma.user.findUnique).mockClear();

    const refused = await exportData();
    expect(refused.status).toBe(429);
    const seconds = Number(refused.headers.get("Retry-After"));
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(EXPORT_RATE.windowMs / 1000);
    expect(await refused.json()).toMatchObject({ error: expect.any(String), retryAfter: seconds });
    expect(db.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("counts each person apart", async () => {
    for (let i = 0; i < EXPORT_RATE.max; i++) await exportData();
    expect((await exportData()).status).toBe(429);
    session.userId = "bob";
    expect((await exportData()).status).toBe(200);
  });

  it("survives a restart: a fresh process reading the same rows refuses the same person", async () => {
    for (let i = 0; i < EXPORT_RATE.max; i++) await exportData();
    vi.resetModules();
    const { GET: freshExport } = await import("@/app/api/user/export/route");
    expect((await freshExport(new NextRequest("http://localhost/api/user/export"))).status).toBe(429);
  });
});
