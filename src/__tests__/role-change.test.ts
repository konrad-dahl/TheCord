// @vitest-environment node
// Promoting and demoting through the real route over an in-memory database: one ROLE_CHANGE entry in the same transaction,
// member.updated on the server stream, nothing for a refused, repeated or failed change, and the migration that names it.
import { NextRequest } from "next/server";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { PATCH } from "@/app/api/servers/[id]/members/[memberId]/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const memberId = (userId: string, serverId = "s1") => `member-${userId}-${serverId}`;
const roleOf = (userId: string) => db.members.find((m) => m.userId === userId && m.serverId === "s1")?.role;

async function change(actor: string, target: string, role: unknown) {
  session.userId = actor;
  const res = await PATCH(
    new NextRequest("http://localhost/api", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }) }),
    ctx({ id: "s1", memberId: memberId(target) }),
  );
  return { status: res.status, body: await res.json() };
}

let events: RealtimeEvent[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carla", "Carla"]] as const) db.addUser(id, name);
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("bob", "s1", "GUEST");
  events = [];
  stop();
  stop = subscribe("s1", (event) => events.push(event));
});

afterEach(() => stop());

describe("changing a role", () => {
  it("promotes: one entry with the new role, and member.updated", async () => {
    const res = await change("alice", "bob", "MODERATOR");
    expect(res.status).toBe(200);
    expect(res.body.member.role).toBe("MODERATOR");
    expect(roleOf("bob")).toBe("MODERATOR");
    expect(db.moderation.audit).toHaveLength(1);
    expect(db.moderation.audit[0]).toMatchObject({ serverId: "s1", action: "ROLE_CHANGE", actorId: "alice", targetId: "bob", role: "MODERATOR" });
    expect(events).toEqual([{ type: "member.updated", userId: "bob", memberId: memberId("bob"), role: "MODERATOR" }]);
  });

  it("demotes the same way", async () => {
    await change("alice", "carla", "GUEST");
    expect(roleOf("carla")).toBe("GUEST");
    expect(db.moderation.audit).toMatchObject([{ action: "ROLE_CHANGE", targetId: "carla", role: "GUEST" }]);
    expect(events).toMatchObject([{ type: "member.updated", userId: "carla", role: "GUEST" }]);
  });

  it("writes nothing and tells nobody when the role is the one the member has", async () => {
    expect((await change("alice", "bob", "GUEST")).status).toBe(200);
    expect(db.moderation.audit).toEqual([]);
    expect(events).toEqual([]);
  });

  it.each([
    ["a moderator", "carla", "bob", "MODERATOR", 403],
    ["a guest", "bob", "carla", "GUEST", 403],
    ["the owner's own role", "alice", "alice", "GUEST", 403],
    ["an unknown role", "alice", "bob", "ADMIN", 400],
  ])("refuses %s and changes nothing", async (_n, actor, target, role, status) => {
    const res = await change(actor, target, role);
    expect(res.status).toBe(status);
    expect(roleOf("bob")).toBe("GUEST");
    expect(db.moderation.audit).toEqual([]);
    expect(events).toEqual([]);
  });

  it("leaves no role change and no entry when the member goes mid-way", async () => {
    const real = db.prisma.member.updateMany.getMockImplementation()!;
    db.prisma.member.updateMany.mockImplementation(async () => ({ count: 0 }));
    const res = await change("alice", "bob", "MODERATOR");
    db.prisma.member.updateMany.mockImplementation(real);
    expect(res.status).toBe(404);
    expect(roleOf("bob")).toBe("GUEST");
    expect(db.moderation.audit).toEqual([]);
    expect(events).toEqual([]);
  });

  it("rolls the role back when the entry cannot be written", async () => {
    const real = db.moderation.models.auditEntry.create;
    db.moderation.models.auditEntry.create = async () => {
      throw new Error("down");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await change("alice", "bob", "MODERATOR");
    db.moderation.models.auditEntry.create = real;
    expect(res.status).toBe(500);
    expect(roleOf("bob")).toBe("GUEST");
    expect(events).toEqual([]);
  });
});

describe("the migration", () => {
  it("adds the audit action and the role column", () => {
    const dir = join(__dirname, "../../prisma/migrations");
    const name = readdirSync(dir).find((e) => e.endsWith("_role_change_audit"))!;
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8").replace(/^--.*$/gm, "").replace(/\s+/g, " ").trim();
    expect(sql).toBe(`ALTER TYPE "ModerationAction" ADD VALUE 'ROLE_CHANGE'; ALTER TABLE "AuditEntry" ADD COLUMN "role" "MemberRole";`);
  });
});
