// @vitest-environment node
// Deleting the account of an owner: a server of theirs that has other members stops the delete with 409 owner_has_members
// and the list of those servers, before anything is removed; once each is handed over, left by the others or deleted, the
// account goes, and a server with only its owner in it goes with it, as it always did.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  return { db: createFakeFilesDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";

let dir: string;
const savedDir = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-account-"));
  process.env.UPLOADS_DIR = dir;
  vi.clearAllMocks();
  db.reset();
  for (const id of ["alice", "bob", "carol"]) db.addUser(id, id);
  // alice owns s1 (bob is in it), s2 (only she is) and s3 (carol is in it); bob owns s4 (only he is)
  for (const [server, owner] of [["s1", "alice"], ["s2", "alice"], ["s3", "alice"], ["s4", "bob"]] as const) {
    db.addServer(server, owner);
    db.addChannel(`c-${server}`, server);
    db.join(owner, server, "OWNER");
  }
  db.join("bob", "s1");
  db.join("carol", "s3");
  session.userId = "alice";
});

afterEach(async () => {
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

const deleteAccount = async () => {
  const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
  return { status: res.status, body: await res.json() };
};

describe("DELETE /api/user/delete for an owner", () => {
  it("answers 409 with the servers that have other members, and deletes nothing", async () => {
    const res = await deleteAccount();
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("owner_has_members");
    expect(res.body.servers).toEqual([
      { id: "s1", name: "Server s1", otherMembers: 1 },
      { id: "s3", name: "Server s3", otherMembers: 1 },
    ]);
    expect(db.users.map((u) => u.id)).toContain("alice");
    expect(db.servers).toHaveLength(4);
    // Not even the sign-in at Clerk is touched
    expect(deleteClerkUser).not.toHaveBeenCalled();
  });

  it("lists a server on end-to-end encryption by an empty name, never by the row's id that stands in its name", async () => {
    Object.assign(db.servers.find((x) => x.id === "s1")!, { name: "s1", nameSealed: new Uint8Array(40).fill(3) });
    const res = await deleteAccount();
    expect(res.body.servers[0]).toEqual({ id: "s1", name: "", otherMembers: 1 });
  });

  it("stays refused for the servers still left, and goes through once none has anyone else in it", async () => {
    // s1 is handed over (bob owns it, alice stays as a moderator): alice is no longer its owner
    db.servers.find((s) => s.id === "s1")!.ownerId = "bob";
    const still = await deleteAccount();
    expect(still.status).toBe(409);
    expect(still.body.servers.map((s: { id: string }) => s.id)).toEqual(["s3"]);

    // s3's other member leaves
    db.members.splice(0, db.members.length, ...db.members.filter((m) => !(m.userId === "carol" && m.serverId === "s3")));
    const res = await deleteAccount();
    expect(res.status).toBe(200);
    expect(db.users.map((u) => u.id)).not.toContain("alice");
    // The server with only its owner in it went with the account; the handed-over one stayed
    expect(db.servers.map((s) => s.id).sort()).toEqual(["s1", "s4"]);
  });

  it("does not stop a person who owns nothing with other members in it", async () => {
    session.userId = "bob";
    // bob owns s4 alone, and is a guest in alice's s1
    const res = await deleteAccount();
    expect(res.status).toBe(200);
    expect(db.servers.map((s) => s.id).sort()).toEqual(["s1", "s2", "s3"]);
  });
});
