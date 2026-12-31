// @vitest-environment node
// Leaving a server and handing it over, through the real routes over an in-memory database (fake-social-db.ts), with the
// real rbac.ts under them: a guest or a moderator leaves and their live stream ends, with no ban and no audit entry; the
// owner cannot leave (409 owner_must_transfer); the transfer swaps OWNER and MODERATOR, moves Server.ownerId and writes one
// TRANSFER entry, and a refused or failed transfer changes nothing; the account of an owner is
// in account-delete-owner.test.ts. The migration that names the audit action is checked too.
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

import { DELETE as LEAVE_OR_KICK } from "@/app/api/servers/[id]/members/[memberId]/route";
import { POST as TRANSFER } from "@/app/api/servers/[id]/transfer/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const as = (userId: string | null) => {
  session.userId = userId;
};
const memberId = (userId: string, serverId = "s1") => `member-${userId}-${serverId}`;
const roleOf = (userId: string, serverId = "s1") => db.members.find((m) => m.userId === userId && m.serverId === serverId)?.role;
const ownerOf = (serverId = "s1") => db.servers.find((s) => s.id === serverId)?.ownerId;

async function leave(userId: string, row = memberId(userId)) {
  as(userId);
  const res = await LEAVE_OR_KICK(new NextRequest("http://localhost/api", { method: "DELETE" }), ctx({ id: "s1", memberId: row }));
  return { status: res.status, body: await res.json() };
}
async function transfer(actor: string, payload: unknown, serverId = "s1") {
  as(actor);
  const res = await TRANSFER(
    new NextRequest("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }),
    ctx({ id: serverId }),
  );
  return { status: res.status, body: await res.json() };
}

let events: RealtimeEvent[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carla", "Carla"], ["dmitri", "Dmitri"]] as const) db.addUser(id, name);
  // s1: alice owns it, carla is a moderator, bob and dmitri are guests. s2: alice alone.
  db.addServer("s1", "alice");
  db.addServer("s2", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c2", "s1", { isPrivate: true });
  db.addChannel("c3", "s2");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("bob", "s1", "GUEST");
  db.join("dmitri", "s1", "GUEST");
  db.join("alice", "s2", "OWNER");
  events = [];
  stop();
  stop = subscribe("s1", (event) => events.push(event));
  as(null);
});

afterEach(() => stop());

describe("leaving a server", () => {
  it.each(["bob", "carla"])("lets %s leave: the row is gone and there is no ban and no audit entry", async (who) => {
    db.post("c1", who, "I was here");
    const res = await leave(who);
    expect(res.status).toBe(200);
    expect(roleOf(who)).toBeUndefined();
    expect(db.moderation.bans).toEqual([]);
    expect(db.moderation.audit).toEqual([]);
    expect(db.messages[0].memberId).toBeNull(); // the message stays, with no membership
    expect(events).toEqual([{ type: "member.removed", userId: who, memberId: memberId(who) }]);
  });

  it("can be done again through the invite: nothing marks the person", async () => {
    await leave("bob");
    expect(db.moderation.bans).toEqual([]);
    expect(db.moderation.timeouts).toEqual([]);
  });

  it("ends the live stream of the person who left, and only theirs", async () => {
    const open = async (userId: string) => {
      as(userId);
      const response = await STREAM(new NextRequest("http://localhost/api/servers/s1/stream"), ctx({ id: "s1" }));
      const reader = response.body!.getReader();
      await reader.read(); // the connection note
      let closed = false;
      void (async () => {
        for (;;) {
          const { done } = await reader.read();
          if (done) return void (closed = true);
        }
      })();
      return () => closed;
    };
    const bobsOpen = await open("bob");
    const dmitrisOpen = await open("dmitri");
    await leave("bob");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bobsOpen()).toBe(true);
    expect(dmitrisOpen()).toBe(false);
  });

  it("refuses the owner with 409 owner_must_transfer and leaves everything as it was", async () => {
    const res = await leave("alice");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("owner_must_transfer");
    expect(roleOf("alice")).toBe("OWNER");
    expect(events).toEqual([]);
  });

  it("lets the old owner leave once the server is handed over", async () => {
    expect((await transfer("alice", { userId: "carla" })).status).toBe(200);
    expect((await leave("alice")).status).toBe(200);
    expect(roleOf("alice")).toBeUndefined();
    expect(ownerOf()).toBe("carla");
  });

  it("answers a second leave like any request from a person who is not a member, and does not let someone remove another person's row this way", async () => {
    expect((await leave("bob")).status).toBe(200);
    expect((await leave("bob")).status).toBe(403);
    // a guest's DELETE on another guest's row is still the kick path, and refused
    expect((await leave("bob", memberId("dmitri"))).status).toBe(403);
    expect(roleOf("dmitri")).toBe("GUEST");
  });
});

describe("handing the server over", () => {
  it("swaps OWNER and MODERATOR, moves the owner and writes one TRANSFER entry", async () => {
    const res = await transfer("alice", { userId: "bob" });
    expect(res.status).toBe(200);
    expect(roleOf("bob")).toBe("OWNER");
    expect(roleOf("alice")).toBe("MODERATOR");
    expect(roleOf("carla")).toBe("MODERATOR");
    expect(ownerOf()).toBe("bob");
    expect(db.members.filter((m) => m.serverId === "s1" && m.role === "OWNER")).toHaveLength(1);
    expect(db.moderation.audit).toHaveLength(1);
    expect(db.moderation.audit[0]).toMatchObject({ serverId: "s1", action: "TRANSFER", actorId: "alice", targetId: "bob" });
    // Open clients ask the page again; the new owner (a guest until now) is told of the private channel they now read
    expect(events.map((e) => e.type).sort()).toEqual(["channel.updated", "server.updated"]);
  });

  it("is the new owner's to use: the old owner can no longer hand it over, and the new one can", async () => {
    await transfer("alice", { userId: "carla" });
    expect((await transfer("alice", { userId: "bob" })).status).toBe(403);
    expect((await transfer("carla", { userId: "alice" })).status).toBe(200);
    expect(ownerOf()).toBe("alice");
  });

  it.each([
    ["a moderator", "carla", { userId: "bob" }, 403],
    ["a guest", "bob", { userId: "bob" }, 403],
    ["someone who is not a member", "dmitri-outside", { userId: "bob" }, 403],
  ])("refuses %s", async (_who, actor, payload, status) => {
    if (actor === "dmitri-outside") db.addUser(actor, actor);
    const res = await transfer(actor, payload);
    expect(res.status).toBe(status);
    expect(ownerOf()).toBe("alice");
    expect(roleOf("bob")).toBe("GUEST");
    expect(db.moderation.audit).toEqual([]);
  });

  it.each([
    ["a person who is not a member of this server", { userId: "nobody" }, 404],
    ["themselves", { userId: "alice" }, 400],
    ["no target", {}, 400],
    ["a target that is not text", { userId: 5 }, 400],
  ])("refuses %s and changes nothing", async (_what, payload, status) => {
    const res = await transfer("alice", payload);
    expect(res.status).toBe(status);
    expect(ownerOf()).toBe("alice");
    expect(roleOf("alice")).toBe("OWNER");
    expect(db.moderation.audit).toEqual([]);
  });

  it("rolls back when the target is gone mid-way: no half-swap, no entry", async () => {
    // The member goes between the lookup and the promotion
    const real = db.prisma.member.updateMany.getMockImplementation()!;
    db.prisma.member.updateMany.mockImplementation(async (args: { where: { userId: string }; data: { role: string } }) => {
      if (args.data.role === "OWNER") db.members.splice(db.members.findIndex((m) => m.userId === "bob" && m.serverId === "s1"), 1);
      return real(args);
    });
    const res = await transfer("alice", { userId: "bob" });
    db.prisma.member.updateMany.mockImplementation(real);
    expect(res.status).toBe(404);
    expect(ownerOf()).toBe("alice");
    expect(roleOf("alice")).toBe("OWNER");
    expect(db.moderation.audit).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe("the migration", () => {
  it("adds the audit action to the enum and nothing else", () => {
    const dir = join(__dirname, "../../prisma/migrations");
    const name = readdirSync(dir).find((e) => e.endsWith("_transfer_audit"))!;
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8").replace(/^--.*$/gm, "").trim();
    expect(sql).toBe(`ALTER TYPE "ModerationAction" ADD VALUE 'TRANSFER';`);
  });
});
