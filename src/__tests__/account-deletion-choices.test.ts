// @vitest-environment node
// The two deletions. Both remove exactly the same from TheCord; DELETE /api/user/delete also deletes the shared Clerk user,
// DELETE /api/user/data never does and ends the session instead. The routes are the real ones; the database is in memory and
// takes its cascades from the fake of the file routes, and the files are real ones in a temporary folder.
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/second-factor/session", () => ({ readSession: vi.fn(async () => ({ sessionId: "sess_1", impersonated: false })) }));
vi.mock("@/lib/auth", () => ({
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { DELETE as DELETE_DATA } from "@/app/api/user/data/route";
import { DELETE as DELETE_SIGN_IN } from "@/app/api/user/delete/route";
import { deleteClerkUser } from "@konrad-dahl/clerk-kit/next";

let dir: string;
const clerk = vi.fn<typeof fetch>();
// Attachment ids are UUIDs: only such a name is ever removed from disk
const ALICE_FILE = "11111111-1111-4111-8111-111111111111";
const BOB_FILE = "22222222-2222-4222-8222-222222222222";

/** alice has a server of her own, a membership in bob's, a message there, a conversation with bob and two files. */
async function world() {
  db.reset();
  for (const id of ["alice", "bob"]) {
    db.addUser(id, id);
    db.users.find((u) => u.id === id)!.clerkId = `user_${id}`;
  }
  db.addServer("own", "alice");
  db.addChannel("c-own", "own");
  db.join("alice", "own", "OWNER");
  db.addServer("bobs", "bob");
  db.addChannel("c-bobs", "bobs");
  db.join("bob", "bobs", "OWNER");
  db.join("alice", "bobs");
  db.messages.push({ id: "m1", serverId: "bobs", channelId: "c-bobs", memberId: db.members.find((m) => m.userId === "alice" && m.serverId === "bobs")!.id, content: "hi" });
  db.addConversation("conv", "alice", "bob");
  db.directMessages.push({ id: "d1", conversationId: "conv", authorId: "alice", content: "hello" });
  for (const [id, uploaderId] of [[ALICE_FILE, "alice"], [BOB_FILE, "bob"]]) {
    db.attachments.push({ id, uploaderId, channelId: "c-bobs", messageId: null, conversationId: null, directMessageId: null, fileName: id, contentType: "text/plain", size: 1 });
    await writeFile(join(dir, id), "x");
  }
  // The newsletter sign-up stores the address in lower case; the account holds it as Clerk wrote it
  db.users.find((u) => u.id === "alice")!.email = "Alice@Example.test";
  for (const email of ["alice@example.test", "bob@example.test"]) db.waitlistSignups.push({ id: email, email });
}

const left = () => ({
  users: db.users.map((u) => u.id),
  servers: db.servers.map((s) => s.id),
  channels: db.channels.map((c) => c.id),
  memberships: db.members.map((m) => `${m.userId}@${m.serverId}`),
  messages: db.messages.map((m) => [m.id, m.memberId]),
  conversations: db.conversations.map((c) => [c.userOneId, c.userTwoId]),
  directMessages: db.directMessages.map((m) => [m.id, m.authorId]),
  attachments: db.attachments.map((a) => a.id),
  files: [ALICE_FILE, BOB_FILE].filter((id) => existsSync(join(dir, id))),
  signups: db.waitlistSignups.map((s) => s.email),
});

const REMOVED_BY_BOTH = {
  users: ["bob"],
  servers: ["bobs"],
  channels: ["c-bobs"],
  memberships: ["bob@bobs"],
  // The message and the direct message stay, with no link to alice
  messages: [["m1", null]],
  conversations: [[null, "bob"]],
  directMessages: [["d1", null]],
  attachments: [BOB_FILE],
  files: [BOB_FILE],
  // Alice's sign-up is gone, another person's stays
  signups: ["bob@example.test"],
};

const run = async (handler: typeof DELETE_DATA, path: string) => {
  session.userId = "alice";
  return (await handler(new NextRequest(`http://localhost${path}`, { method: "DELETE" }))).status;
};
const deleteData = () => run(DELETE_DATA, "/api/user/data");
const deleteSignIn = () => run(DELETE_SIGN_IN, "/api/user/delete");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-choices-"));
  vi.stubEnv("UPLOADS_DIR", dir);
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test");
  vi.clearAllMocks();
  clerk.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", clerk);
  await world();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("delete my data on TheCord", () => {
  it("removes the person's rows and files here, keeps the Clerk user and ends the session", async () => {
    expect(await deleteData()).toBe(200);
    expect(left()).toEqual(REMOVED_BY_BOTH);
    expect(deleteClerkUser).not.toHaveBeenCalled();
    // The one thing asked of Clerk
    expect(clerk.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([["POST", "https://api.clerk.com/v1/sessions/sess_1/revoke"]]);
  });

  it("stands when Clerk will not end the session, which the page's own sign-out then does", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    clerk.mockResolvedValue(new Response("{}", { status: 500 }));
    expect(await deleteData()).toBe(200);
    expect(left()).toEqual(REMOVED_BY_BOTH);
  });

  it("asks Clerk nothing for a demo user, who has no session there", async () => {
    db.users.find((u) => u.id === "alice")!.clerkId = "mock-alice";
    expect(await deleteData()).toBe(200);
    expect(clerk).not.toHaveBeenCalled();
  });

  it("is refused for an owner of a server with other members, before anything is removed", async () => {
    db.join("bob", "own");
    const before = left();
    expect(await deleteData()).toBe(409);
    expect(left()).toEqual(before);
    expect(clerk).not.toHaveBeenCalled();
  });
});

describe("the newsletter sign-up under the account's address", () => {
  it.each([["the data", deleteData], ["the sign-in too", deleteSignIn]])("goes in the same transaction as the account when deleting %s", async (_, remove) => {
    expect(await remove()).toBe(200);
    expect(db.prisma.waitlistSignup.deleteMany).toHaveBeenCalledWith({ where: { email: "alice@example.test" } });
    expect(db.prisma.$transaction).toHaveBeenCalledTimes(1);
    // The array handed to the transaction holds that very delete
    expect(db.prisma.$transaction.mock.calls[0][0]).toContain(db.prisma.waitlistSignup.deleteMany.mock.results[0].value);
    expect(db.waitlistSignups.map((s) => s.email)).toEqual(["bob@example.test"]);
  });

  it("is not needed for the deletion: an account that never signed up is deleted the same", async () => {
    db.waitlistSignups.length = 0;
    expect(await deleteData()).toBe(200);
    expect(db.users.map((u) => u.id)).toEqual(["bob"]);
  });
});

describe("delete the shared sign-in too", () => {
  it("removes the same here and deletes the Clerk user", async () => {
    expect(await deleteSignIn()).toBe(200);
    expect(left()).toEqual(REMOVED_BY_BOTH);
    expect(deleteClerkUser).toHaveBeenCalledWith("user_alice", { secretKey: "sk_test" });
  });

  it("asks Clerk only after the data is gone", async () => {
    vi.mocked(deleteClerkUser).mockImplementationOnce(async () => {
      expect(left()).toEqual(REMOVED_BY_BOTH);
    });
    expect(await deleteSignIn()).toBe(200);
    expect(deleteClerkUser).toHaveBeenCalledTimes(1);
  });

  it("leaves the sign-in and the data as they were when the database fails, so it can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = left();
    db.prisma.member.findMany.mockRejectedValueOnce(new Error("the database is gone"));
    expect(await deleteSignIn()).toBe(500);
    expect(left()).toEqual(before);
    expect(deleteClerkUser).not.toHaveBeenCalled();
  });

  it("says that only the sign-in is left when Clerk fails after the data", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(deleteClerkUser).mockRejectedValueOnce(new Error("Clerk is down"));
    session.userId = "alice";
    const res = await DELETE_SIGN_IN(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "sign_in_not_deleted" });
    expect(left()).toEqual(REMOVED_BY_BOTH);
  });
});
