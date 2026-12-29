// @vitest-environment node
// Deleting the account closes every stream of the person in the same request, a voice connection and the stream of their
// own among them, and the streams of the members of a server that went with it. The real route runs over an in-memory database.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listStreams } from "@/lib/limits";
import { registerGuardedStream, resetStreamGuard } from "@/lib/realtime/stream-guard";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  return { db: createFakeFilesDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ deleteClerkUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => db.users.find((u) => u.id === session.userId) ?? null,
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";

let dir: string;
const savedDir = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-streams-"));
  process.env.UPLOADS_DIR = dir;
  vi.clearAllMocks();
  resetStreamGuard();
  db.reset();
  for (const id of ["alice", "bob"]) db.addUser(id, id);
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  db.addServer("s2", "bob");
  db.addChannel("c2", "s2");
  db.join("bob", "s2", "OWNER");
  db.join("alice", "s2", "GUEST");
  session.userId = "alice";
});

afterEach(async () => {
  if (savedDir === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

const open = (person: string, serverId: string | null, kind: string, closed: string[]) =>
  registerGuardedStream(person, serverId, () => closed.push(`${person}:${serverId ?? "-"}:${kind}`), { kind, clerkId: `user_${person}` });

describe("DELETE /api/user/delete", () => {
  it("closes every stream of the person, to every server and their own, and nobody else's", async () => {
    const closed: string[] = [];
    open("alice", "s1", "server", closed);
    open("alice", "s2", "server", closed);
    open("alice", "s2", "voice", closed);
    open("alice", null, "me", closed);
    open("bob", "s2", "server", closed);
    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect(closed.sort()).toEqual(["alice:-:me", "alice:s1:server", "alice:s2:server", "alice:s2:voice"]);
    expect(listStreams().map((s) => s.personId)).toEqual(["bob"]);
  });

  it("closes the streams all the same when Clerk refuses the deletion, since the data is gone", async () => {
    vi.mocked(deleteClerkUser).mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const closed: string[] = [];
    open("alice", "s1", "server", closed);
    db.users.find((u) => u.id === "alice")!.clerkId = "user_alice";
    const res = await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(502);
    expect(closed).toEqual(["alice:s1:server"]);
  });
});
