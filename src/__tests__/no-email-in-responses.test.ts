// @vitest-environment node
// What the routes and the server-rendered chat page send to a browser describes other people by id and name only.
// The mocked database rows carry email addresses, as the real ones do, and none of them may come out.
import { NextRequest } from "next/server";
import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser, isServerMember } from "@/lib/auth";
import { canCreateChannel, canEditServer, canPost, canRenameChannel, getServerMember, isServerOwner } from "@/lib/rbac";
import { canEditMessage } from "@/lib/rbac-message-edit";

vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    auditEntry: { create: vi.fn() },
    message: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    server: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
    channel: { findMany: vi.fn(async () => []), findFirst: vi.fn(), aggregate: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
    channelRead: { findUnique: vi.fn(async () => null) },
    timeout: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    ban: { findUnique: vi.fn(async () => null) },
    userBlock: { findMany: vi.fn(async () => []) },
    report: { count: vi.fn(async () => 0) },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));
// getAcceptedUser is the terms gate over getAuthenticatedUser; these tests are about the responses behind it, so it lets the mocked user through.
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return {
    getAuthenticatedUser,
    getAcceptedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }),
    isServerMember: vi.fn(),
    redirectToSignIn: vi.fn(),
  };
});
vi.mock("@/lib/rbac", () => ({
  getServerMember: vi.fn(),
  canPost: vi.fn(),
  isServerOwner: vi.fn(),
  canEditServer: vi.fn(),
  canDeleteServer: vi.fn(),
  canGenerateInvite: vi.fn(),
  resolveMemberAction: vi.fn(),
  getMessageRemoval: vi.fn(),
  canCreateChannel: vi.fn(),
  canRenameChannel: vi.fn(),
  canReorderChannels: vi.fn(),
  canDeleteChannel: vi.fn(),
}));
vi.mock("@/lib/rbac-message-edit", () => ({ canEditMessage: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { GET as getMembers } from "@/app/api/servers/[id]/members/route";
import { PATCH as patchMember } from "@/app/api/servers/[id]/members/[memberId]/route";
import { GET as getChannels, POST as postChannel } from "@/app/api/servers/[id]/channels/route";
import { PATCH as patchChannel } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { GET as getMessages, POST as postMessage } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { PATCH as patchMessage } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { GET as getServer, PATCH as patchServer } from "@/app/api/servers/[id]/route";
import { POST as postServer } from "@/app/api/servers/route";
import ServerChatPage from "@/site/pages/ServerChatPage";
import { TERMS_VERSION } from "@/lib/terms";

const at = new Date("2026-12-14T10:00:00Z");
const me = { id: "u-me", clerkId: "user_me", name: "Me Myself", email: "me.myself@example.test", createdAt: at, termsVersion: TERMS_VERSION };
const alice = { id: "u-alice", name: "Alice Berg", email: "alice.berg@example.test" };
const bo = { id: "u-bo", name: null, email: "bo.secret@example.test" };
const ADDRESSES = [me.email, alice.email, bo.email];

const memberRow = (id: string, role: MemberRole, user: { id: string; name: string | null; email: string }) => ({
  id,
  role,
  userId: user.id,
  serverId: "s1",
  createdAt: at,
  user,
});
const messageRow = (id: string, member: ReturnType<typeof memberRow> | null) => ({
  id,
  clientId: `00000000-0000-4000-8000-00000000000${id.length}`,
  content: "hello",
  status: "SENT",
  sentAt: at,
  sequence: 1,
  memberId: member?.id ?? null,
  serverId: "s1",
  channelId: "c1",
  createdAt: at,
  member,
});
const channelRow = (id: string, name: string, position: number) => ({ id, name, position, serverId: "s1", createdAt: at });
const members = [memberRow("m-alice", MemberRole.OWNER, alice), memberRow("m-bo", MemberRole.GUEST, bo)];

/** Every key in the value, at any depth. */
function keys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keys);
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]);
  }
  return [];
}

/** The value carries no key named email and no address, not even as part of a string. */
function expectNoEmail(value: unknown) {
  expect(keys(value)).not.toContain("email");
  const text = JSON.stringify(value);
  for (const address of ADDRESSES) expect(text).not.toContain(address);
  expect(text).not.toContain("@");
}

/** Every prop handed to a component anywhere in a rendered element tree, as plain data. */
function propsOf(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(propsOf);
  if (isValidElement<Record<string, unknown>>(node)) {
    return Object.fromEntries(Object.entries(node.props).map(([k, v]) => [k, propsOf(v)]));
  }
  if (node instanceof Date) return node.toISOString();
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, propsOf(v)]));
  return typeof node === "function" ? undefined : node;
}

const params = <T extends object>(p: T) => ({ params: Promise.resolve(p) });
const request = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/api", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue(me as never);
  vi.mocked(isServerMember).mockResolvedValue(true);
  vi.mocked(getServerMember).mockResolvedValue({ ...memberRow("m-me", MemberRole.GUEST, me), user: me } as never);
  vi.mocked(canPost).mockResolvedValue(true);
  vi.mocked(canEditMessage).mockResolvedValue(true);
});

describe("members routes", () => {
  it("GET /members lists members by id and name", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue(members as never);
    const res = await getMembers(request("GET"), params({ id: "s1" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.members.map((m: { user: unknown }) => m.user)).toEqual([
      { id: "u-alice", name: "Alice Berg", avatarId: null },
      { id: "u-bo", name: "bo.secret", avatarId: null },
    ]);
    expectNoEmail(body);
  });

  it("PATCH /members/[memberId] answers with the changed member's id and name", async () => {
    vi.mocked(isServerOwner).mockResolvedValue(true);
    vi.mocked(prisma.member.findUnique)
      .mockResolvedValueOnce({ ...members[1], user: bo } as never)
      .mockResolvedValueOnce({ ...members[1], role: MemberRole.MODERATOR, user: bo } as never);
    vi.mocked(prisma.member.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (work: (tx: unknown) => unknown) => work(prisma)) as never);
    const res = await patchMember(request("PATCH", { role: "MODERATOR" }), params({ id: "s1", memberId: "m-bo" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.member.role).toBe("MODERATOR");
    expect(body.member.user).toEqual({ id: "u-bo", name: "bo.secret", avatarId: null });
    expectNoEmail(body);
  });
});

describe("messages routes", () => {
  beforeEach(() => {
    vi.mocked(prisma.channel.findFirst).mockResolvedValue({ id: "c1" } as never);
  });

  const withAuthor = messageRow("msg-1", members[0]);
  const fromBo = messageRow("msg-22", members[1]);
  const fromDeletedUser = messageRow("msg-333", null);

  it("GET /messages sends each author as id and name, and a deleted author as no member", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValue([fromDeletedUser, fromBo, withAuthor] as never);
    const res = await getMessages(request("GET"), params({ id: "s1", channelId: "c1" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.messages).toHaveLength(3);
    expect(body.messages[0].member.user).toEqual({ id: "u-alice", name: "Alice Berg", avatarId: null });
    expect(body.messages[1].member.user).toEqual({ id: "u-bo", name: "bo.secret", avatarId: null });
    expect(body.messages[2].member).toBeNull();
    expectNoEmail(body);
  });

  const send = { clientId: "11111111-1111-4111-8111-111111111111", content: "hello", sentAt: new Date().toISOString(), sequence: 1 };

  it("POST /messages answers with the new message and no address", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.message.create).mockResolvedValue(fromBo as never);
    const res = await postMessage(request("POST", send), params({ id: "s1", channelId: "c1" }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.member.user).toEqual({ id: "u-bo", name: "bo.secret", avatarId: null });
    expectNoEmail(body);
  });

  it("POST /messages answers a repeated clientId with the stored message and no address", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({ ...fromBo, authorUserId: me.id, content: send.content, sequence: send.sequence } as never);
    const res = await postMessage(request("POST", send), params({ id: "s1", channelId: "c1" }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expectNoEmail(body);
  });

  it("PATCH /messages/[messageId] answers with the edited message and no address", async () => {
    vi.mocked(prisma.message.update).mockResolvedValue(fromBo as never);
    const res = await patchMessage(request("PATCH", { content: "edited" }), params({ id: "s1", channelId: "c1", messageId: "msg-22" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.message.member.user).toEqual({ id: "u-bo", name: "bo.secret", avatarId: null });
    expectNoEmail(body);
  });
});

describe("channels routes", () => {
  const channels = [channelRow("c1", "general", 0), channelRow("c2", "critique", 1)];

  it("GET /channels lists the channels and nothing about people", async () => {
    vi.mocked(prisma.channel.findMany).mockResolvedValue(channels as never);
    const res = await getChannels(request("GET"), params({ id: "s1" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.channels.map((c: { name: string }) => c.name)).toEqual(["general", "critique"]);
    expectNoEmail(body);
  });

  it("POST /channels answers with the new channel and no address", async () => {
    vi.mocked(canCreateChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.aggregate).mockResolvedValue({ _max: { position: 1 } } as never);
    vi.mocked(prisma.channel.create).mockResolvedValue(channelRow("c3", "gear", 2) as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (work: (tx: unknown) => Promise<unknown>) => work(prisma)) as never);
    const res = await postChannel(request("POST", { name: "gear" }), params({ id: "s1" }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.channel).toMatchObject({ id: "c3", name: "gear", position: 2, serverId: "s1" });
    expectNoEmail(body);
  });

  it("PATCH /channels/[channelId] answers with the renamed channel and no address", async () => {
    vi.mocked(canRenameChannel).mockResolvedValue(true);
    vi.mocked(prisma.channel.findMany).mockResolvedValue(channels as never);
    vi.mocked(prisma.channel.update).mockResolvedValue(channelRow("c2", "reviews", 1) as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (work: (tx: unknown) => Promise<unknown>) => work(prisma)) as never);
    const res = await patchChannel(request("PATCH", { name: "reviews" }), params({ id: "s1", channelId: "c2" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.channel).toMatchObject({ id: "c2", name: "reviews", position: 1 });
    expectNoEmail(body);
  });
});

describe("server routes", () => {
  const server = {
    id: "s1",
    name: "Crew",
    inviteCode: "abc",
    isRestricted: false,
    createdAt: at,
    owner: alice,
    members,
    channels: [channelRow("c1", "general", 0)],
  };

  it("GET /servers/[id] names the owner and the members by id and name", async () => {
    vi.mocked(prisma.server.findUnique).mockResolvedValue(server as never);
    const res = await getServer(request("GET"), params({ id: "s1" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.owner).toEqual({ id: "u-alice", name: "Alice Berg", avatarId: null });
    expect(body.members.map((m: { name: string }) => m.name)).toEqual(["Alice Berg", "bo.secret"]);
    expectNoEmail(body);
  });

  it("PATCH /servers/[id] answers with the owner as id and name", async () => {
    vi.mocked(canEditServer).mockResolvedValue(true);
    vi.mocked(prisma.server.update).mockResolvedValue(server as never);
    const res = await patchServer(request("PATCH", { name: "Crew" }), params({ id: "s1" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.owner).toEqual({ id: "u-alice", name: "Alice Berg", avatarId: null });
    expectNoEmail(body);
  });

  it("POST /servers answers with the new server and no address", async () => {
    vi.mocked(prisma.server.create).mockResolvedValue({ ...server, owner: me, members: [memberRow("m-me", MemberRole.OWNER, me)] } as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (work: (tx: unknown) => Promise<unknown>) => work(prisma)) as never);
    const res = await postServer(request("POST", { name: "Crew", isRestricted: false }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.owner).toEqual({ id: "u-me", name: "Me Myself", avatarId: null });
    expect(body.channels.map((c: { name: string }) => c.name)).toEqual(["general"]);
    expectNoEmail(body);
  });
});

describe("the server-rendered chat page", () => {
  it("hands the client components names and ids and no address", async () => {
    vi.mocked(getServerMember).mockResolvedValue({ ...memberRow("m-me", MemberRole.GUEST, me), user: me } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({
      id: "s1",
      name: "Crew",
      inviteCode: "abc",
      isRestricted: false,
      createdAt: at,
      members: [...members, memberRow("m-me", MemberRole.GUEST, me)],
      channels: [channelRow("c1", "general", 0), channelRow("c2", "critique", 1)],
    } as never);
    // The person's own memberships, read for what is unread: none have messages here
    vi.mocked(prisma.member.findMany).mockResolvedValue([] as never);
    const tree = await ServerChatPage({ lang: "en", params: Promise.resolve({ id: "s1", channelId: "c2" }) });
    const props = propsOf(tree);
    expect(JSON.stringify(props)).toContain("Alice Berg");
    expect(JSON.stringify(props)).toContain("bo.secret");
    expectNoEmail(props);
  });
});
