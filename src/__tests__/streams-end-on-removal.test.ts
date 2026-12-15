// @vitest-environment node
// A ban, a removal, leaving a server and deleting a server close the person's streams to that server in the same request,
// whatever holds them (a chat stream here, a voice connection stands in for the second kind), and leave their streams to
// other servers alone. The real routes run over an in-memory database (fake-social-db.ts).
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listStreams } from "@/lib/limits";
import { registerGuardedStream, resetStreamGuard } from "@/lib/realtime/stream-guard";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/uploads", () => ({ removeStoredFiles: vi.fn(async () => {}) }));
vi.mock("@/lib/attachments-db", () => ({ attachmentIdsWhere: vi.fn(async () => []) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  isServerMember: async () => true,
}));

import { DELETE as KICK } from "@/app/api/servers/[id]/members/[memberId]/route";
import { POST as BAN } from "@/app/api/servers/[id]/members/[memberId]/ban/route";
import { DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const memberId = (userId: string, serverId = "s1") => `member-${userId}-${serverId}`;
const json = (method: string, payload?: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
});

/** Every stream the test opened that has been closed, by whom, to which server and of what kind. */
const closed: string[] = [];

/** Opens a chat stream and a voice connection of `person` to a server. */
function openStreams(person: string, serverId: string) {
  registerGuardedStream(person, serverId, () => closed.push(`${person}:${serverId}:server`), { kind: "server", clerkId: `user_${person}` });
  registerGuardedStream(person, serverId, () => closed.push(`${person}:${serverId}:voice`), { kind: "voice", clerkId: `user_${person}` });
}

beforeEach(() => {
  closed.length = 0;
  vi.clearAllMocks();
  resetStreamGuard();
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carla", "Carla"]] as const) db.addUser(id, name);
  db.addServer("s1", "alice");
  db.addServer("s2", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c2", "s2");
  for (const server of ["s1", "s2"]) db.join("alice", server, "OWNER");
  for (const server of ["s1", "s2"]) db.join("bob", server, "GUEST");
  db.join("carla", "s1", "GUEST");
  session.userId = "alice";
});

describe("streams end in the request that changed the person's standing", () => {
  it("a ban closes the person's streams to the server, and no other", async () => {
    openStreams("bob", "s1");
    openStreams("bob", "s2");
    openStreams("carla", "s1");
    const res = await BAN(new NextRequest("http://localhost/api", json("POST", { reason: "spam" })), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(closed.sort()).toEqual(["bob:s1:server", "bob:s1:voice"]);
    expect(listStreams().map((s) => `${s.personId}:${s.serverId}`).sort()).toEqual(["bob:s2", "bob:s2", "carla:s1", "carla:s1"]);
  });

  it("a removal closes them", async () => {
    openStreams("bob", "s1");
    const res = await KICK(new NextRequest("http://localhost/api", json("DELETE", {})), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(closed.sort()).toEqual(["bob:s1:server", "bob:s1:voice"]);
  });

  it("leaving closes them", async () => {
    openStreams("bob", "s1");
    openStreams("bob", "s2");
    session.userId = "bob";
    const res = await KICK(new NextRequest("http://localhost/api", json("DELETE")), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(200);
    expect(closed.sort()).toEqual(["bob:s1:server", "bob:s1:voice"]);
  });

  it("deleting the server closes every member's streams to it", async () => {
    // The stand-in database has no server delete: this one removes the server and its memberships, as the cascade does
    (db.prisma.server as Record<string, unknown>).delete = vi.fn(async ({ where }: { where: { id: string } }) => {
      db.members.splice(0, db.members.length, ...db.members.filter((m) => m.serverId !== where.id));
      db.servers.splice(0, db.servers.length, ...db.servers.filter((x) => x.id !== where.id));
    });
    openStreams("bob", "s1");
    openStreams("carla", "s1");
    openStreams("bob", "s2");
    const res = await DELETE_SERVER(new NextRequest("http://localhost/api", { method: "DELETE" }), ctx({ id: "s1" }));
    expect(res.status).toBe(200);
    expect(closed.sort()).toEqual(["bob:s1:server", "bob:s1:voice", "carla:s1:server", "carla:s1:voice"]);
  });

  it("a refused ban closes nothing", async () => {
    openStreams("bob", "s1");
    session.userId = "carla"; // a guest cannot ban
    const res = await BAN(new NextRequest("http://localhost/api", json("POST", { reason: "spam" })), ctx({ id: "s1", memberId: memberId("bob") }));
    expect(res.status).toBe(403);
    expect(closed).toEqual([]);
  });
});
