// @vitest-environment node
// What a delete takes with it on an encrypted service: deleting a private channel, a conversation (both its accounts gone) or
// an account removes the group, its commits and its messages, and nothing that somebody can still read. The routes are the
// real ones; the database is in memory and takes its rule for a deleted channel from prisma/schema.prisma.
import { readdirSync, readFileSync } from "node:fs";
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
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getVerifiedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
  getAcceptedUser: async () => ({ user: session.userId ? { id: session.userId } : null, refusal: null }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { DELETE as DELETE_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-e2ee-delete-"));
  vi.stubEnv("UPLOADS_DIR", dir);
  vi.stubEnv("E2EE_ENABLED", "true");
  db.reset();
  for (const id of ["alice", "bob", "carol"]) db.addUser(id, id);
  db.addServer("s1", "carol");
  db.join("carol", "s1", "OWNER");
  db.join("alice", "s1");
  db.join("bob", "s1");
  db.addChannel("general", "s1");
  db.addChannel("random", "s1");
  db.addChannel("secret", "s1", "secret", { isPrivate: true });
  db.listOn("secret", "carol");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** A group with a device of each person named, one commit and one message. */
function group(id: string, people: string[], facts: { serverId?: string; channelId?: string; closedChannelId?: string; closedAt?: Date } = {}) {
  db.e2eeGroups.push({ id, serverId: null, channelId: null, closedChannelId: null, closedAt: null, ...facts });
  for (const userId of people) db.e2eeGroupMembers.push({ groupId: id, userId, deviceId: `device-${userId}` });
  db.e2eeCommits.push({ groupId: id, epoch: 0 });
  db.e2eeMessages.push({ groupId: id, seq: 1 });
}
/** What is left of a group: its row, its commits and its messages. */
const left = (id: string) => [db.e2eeGroups.filter((g) => g.id === id), db.e2eeCommits.filter((c) => c.groupId === id), db.e2eeMessages.filter((m) => m.groupId === id)].map((rows) => rows.length);
const GONE = [0, 0, 0];
const KEPT = [1, 1, 1];

const deleteChannel = async (channelId: string) => {
  session.userId = "carol";
  const res = await DELETE_CHANNEL(new NextRequest("http://localhost/x", { method: "DELETE" }), { params: Promise.resolve({ id: "s1", channelId }) });
  return res.status;
};
const deleteAccount = async (userId: string) => {
  session.userId = userId;
  return (await DELETE_ACCOUNT(new NextRequest("http://localhost/api/user/delete", { method: "DELETE" }))).status;
};

describe("deleting a private channel", () => {
  it("answers 200 and removes the channel's group with its commits and messages, also while the server has its own group", async () => {
    group("whole", ["carol", "alice"], { serverId: "s1" });
    group("secret-group", ["carol"], { serverId: "s1", channelId: "secret" });
    expect(await deleteChannel("secret")).toBe(200);
    expect(left("secret-group")).toEqual(GONE);
    expect(left("whole")).toEqual(KEPT);
  });

  it("removes the closed groups the channel had while it was private before", async () => {
    group("whole", ["carol"], { serverId: "s1" });
    group("old", ["carol"], { serverId: "s1", closedChannelId: "secret", closedAt: new Date() });
    expect(await deleteChannel("secret")).toBe(200);
    expect(left("old")).toEqual(GONE);
  });

  it("leaves the server's one group, which carries every public channel", async () => {
    group("whole", ["carol", "alice"], { serverId: "s1" });
    expect(await deleteChannel("general")).toBe(200);
    expect(left("whole")).toEqual(KEPT);
  });
});

describe("deleting an account", () => {
  it("removes the group of the person's own devices with its commits and messages", async () => {
    group("alice-self", ["alice"]);
    db.e2eeSelfGroups.push({ userId: "alice", groupId: "alice-self" });
    group("bob-self", ["bob"]);
    db.e2eeSelfGroups.push({ userId: "bob", groupId: "bob-self" });
    expect(await deleteAccount("alice")).toBe(200);
    expect(left("alice-self")).toEqual(GONE);
    expect(left("bob-self")).toEqual(KEPT);
  });

  it("removes a group only that person was in and nothing names (the one left over when two devices made one at once)", async () => {
    group("leftover", ["alice"]);
    expect(await deleteAccount("alice")).toBe(200);
    expect(left("leftover")).toEqual(GONE);
  });

  it("keeps a conversation's group while the other person has the conversation, and removes it with the conversation", async () => {
    db.addConversation("conv", "alice", "bob");
    group("dm", ["alice", "bob"]);
    db.e2eeDirects.push({ conversationId: "conv", groupId: "dm" });
    expect(await deleteAccount("alice")).toBe(200);
    expect(db.conversations).toHaveLength(1);
    expect(left("dm")).toEqual(KEPT);
    expect(await deleteAccount("bob")).toBe(200);
    expect(db.conversations).toHaveLength(0);
    expect(left("dm")).toEqual(GONE);
    expect(db.e2eeDirects).toEqual([]);
  });

  it("keeps the group of a conversation the other person never joined: the conversation is theirs still", async () => {
    db.addConversation("conv", "alice", "bob");
    group("dm", ["alice"]);
    db.e2eeDirects.push({ conversationId: "conv", groupId: "dm" });
    expect(await deleteAccount("alice")).toBe(200);
    expect(left("dm")).toEqual(KEPT);
  });

  it("removes the groups of a server that goes with the account, private channels included", async () => {
    db.members.splice(0, db.members.length, ...db.members.filter((m) => m.userId === "carol"));
    group("whole", ["carol"], { serverId: "s1" });
    group("secret-group", ["carol"], { serverId: "s1", channelId: "secret" });
    expect(await deleteAccount("carol")).toBe(200);
    expect(left("whole")).toEqual(GONE);
    expect(left("secret-group")).toEqual(GONE);
  });

  it("does it with the switch off too: what was stored while it was on still goes", async () => {
    vi.stubEnv("E2EE_ENABLED", "");
    group("alice-self", ["alice"]);
    db.e2eeSelfGroups.push({ userId: "alice", groupId: "alice-self" });
    expect(await deleteAccount("alice")).toBe(200);
    expect(left("alice-self")).toEqual(GONE);
  });
});

// The rules the fake database above stands for, in the migrations themselves
describe("the migrations behind it", () => {
  const sql = (suffix: string) => {
    const name = readdirSync("prisma/migrations").find((entry) => entry.endsWith(suffix));
    return readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8");
  };

  it("delete a group with its channel, open or closed, and what the group holds with the group", () => {
    const added = sql("_e2ee_delete_with_place");
    for (const column of ["channelId", "closedChannelId"]) {
      expect(added).toContain(`CONSTRAINT "E2eeGroup_${column}_fkey" FOREIGN KEY ("${column}") REFERENCES "Channel"("id") ON DELETE CASCADE`);
    }
    for (const table of ["E2eeCommit", "E2eeMessage"]) {
      expect(sql("_add_e2ee_storage")).toContain(`CONSTRAINT "${table}_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE`);
    }
  });

  it("clear away what earlier deletes left, and only groups nothing names and no device is in", () => {
    const statement = sql("_e2ee_delete_with_place").match(/^DELETE FROM "E2eeGroup"[^;]*;/m)![0];
    expect(statement).toContain('"serverId" IS NULL');
    for (const table of ["E2eeDirect", "E2eeSelfGroup", "E2eeGroupMember"]) expect(statement).toContain(`NOT EXISTS (SELECT 1 FROM "${table}"`);
  });
});
