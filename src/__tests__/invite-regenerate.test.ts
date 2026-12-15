// @vitest-environment node
// Replacing the invite link: owners and moderators only, a new code and one audit entry in one transaction, a taken code
// drawn again, and the migration that names the audit action. The rules run for real over a mocked database.
import { NextRequest } from "next/server";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole, Prisma } from "@prisma/client";

const tx = { server: { update: vi.fn() }, auditEntry: { create: vi.fn() } };
vi.mock("@/lib/prisma", () => ({
  prisma: { member: { findFirst: vi.fn() }, $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) },
}));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => ({ user: { id: "u1" }, refusal: null })),
}));

import { prisma } from "@/lib/prisma";
import { POST } from "@/app/api/servers/[id]/invite/regenerate/route";

const call = () => POST(new NextRequest("http://localhost/api/servers/s1/invite/regenerate", { method: "POST" }), { params: Promise.resolve({ id: "s1" }) });
const asRole = (role: MemberRole | null) => vi.mocked(prisma.member.findFirst).mockResolvedValue((role ? { role } : null) as never);

beforeEach(() => {
  vi.clearAllMocks();
  tx.server.update.mockImplementation(async ({ data }: { data: { inviteCode: string } }) => ({ inviteCode: data.inviteCode }));
});

describe("POST /api/servers/[id]/invite/regenerate", () => {
  it.each([MemberRole.OWNER, MemberRole.MODERATOR])("lets a %s replace the code and writes the audit entry", async (role) => {
    asRole(role);
    const res = await call();
    expect(res.status).toBe(200);
    const { inviteCode } = await res.json();
    expect(inviteCode).toMatch(/^[A-Za-z0-9_-]{10}$/);
    expect(tx.server.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "s1" }, data: { inviteCode } }));
    expect(tx.auditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ serverId: "s1", action: "INVITE_REGENERATED", actorId: "u1", targetId: null }),
    });
  });

  it.each([MemberRole.GUEST, null])("refuses %s and changes nothing", async (role) => {
    asRole(role);
    const res = await call();
    expect(res.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("draws again when the unique index refuses the code, and gives up after three", async () => {
    asRole(MemberRole.OWNER);
    const taken = () => new Prisma.PrismaClientKnownRequestError("taken", { code: "P2002", clientVersion: "5" });
    tx.server.update.mockRejectedValueOnce(taken());
    expect((await call()).status).toBe(200);
    expect(tx.server.update).toHaveBeenCalledTimes(2);

    tx.server.update.mockReset().mockRejectedValue(taken());
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call()).status).toBe(500);
    expect(tx.server.update).toHaveBeenCalledTimes(3);
  });
});

describe("the migration", () => {
  it("adds the audit action to the enum and nothing else", () => {
    const dir = join(__dirname, "../../prisma/migrations");
    const name = readdirSync(dir).find((e) => e.endsWith("_invite_regenerated_audit"))!;
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8").replace(/^--.*$/gm, "").trim();
    expect(sql).toBe(`ALTER TYPE "ModerationAction" ADD VALUE 'INVITE_REGENERATED';`);
  });
});
