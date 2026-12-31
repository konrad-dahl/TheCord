// @vitest-environment node
// The invite code goes to owners and moderators only. A guest's API responses and the props of the server-rendered
// pages carry no inviteCode key at all, not even an empty one. The code is the token of the invite that works now (Invite), and
// the column of the first kind (Server.inviteCode) is not read. The rules run for real over a mocked database.
import { NextRequest } from "next/server";
import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser, isServerMember } from "@/lib/auth";
import { TERMS_VERSION } from "@/lib/terms";

vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { findMany: vi.fn(), findFirst: vi.fn() },
    server: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn(async () => 0) },
    message: { groupBy: vi.fn(), findFirst: vi.fn(async () => null) },
    channel: { findMany: vi.fn(async () => [{ id: "c1", name: "general", position: 0, serverId: "s1", createdAt: new Date("2026-12-14T10:00:00Z") }]) },
    timeout: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    ban: { findUnique: vi.fn(async () => null) },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(prisma)),
    userBlock: { findMany: vi.fn(async () => []) },
    report: { count: vi.fn(async () => 0) },
    joinRequest: { groupBy: vi.fn(async () => []), count: vi.fn(async () => 0) },
  },
}));
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return {
    getAuthenticatedUser,
    getAcceptedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }),
    isServerMember: vi.fn(),
    redirectToSignIn: vi.fn(),
  };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { GET as getServer, PATCH as patchServer } from "@/app/api/servers/[id]/route";
import { POST as postServer } from "@/app/api/servers/route";
import ServerChatPage from "@/site/pages/ServerChatPage";
import ServersPage from "@/site/pages/ServersPage";

const at = new Date("2026-12-14T10:00:00Z");
const CODE = "secret-code";
// The viewer has accepted the current terms, so the pages render past the terms gate.
const me = { id: "u-me", clerkId: "user_me", name: "Me Myself", email: "me.myself@example.test", createdAt: at, termsVersion: TERMS_VERSION, termsAcceptedAt: at };
const alice = { id: "u-alice", name: "Alice Berg", email: "alice.berg@example.test" };

const memberRow = (id: string, role: MemberRole, user: { id: string; name: string | null; email: string }) => ({
  id,
  role,
  userId: user.id,
  serverId: "s1",
  createdAt: at,
  user,
});
const server = {
  id: "s1",
  name: "Crew",
  inviteCode: "the-column-of-the-first-kind-is-not-read",
  // The link that works now (the secret is the invite's token)
  invites: [{ token: CODE, createdAt: at, expiresAt: new Date("2099-01-01T00:00:00Z"), maxUses: null, uses: 0, revokedAt: null }],
  isRestricted: false,
  createdAt: at,
  ownerId: alice.id,
  owner: alice,
  members: [memberRow("m-alice", MemberRole.OWNER, alice)],
  channels: [{ id: "c1", name: "general", position: 0, serverId: "s1", createdAt: at }],
};

/** Every key in the value, at any depth. */
function keys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keys);
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]);
  return [];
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

/** The viewer's membership in server s1, as the rules read it from the database. */
function viewerIs(role: MemberRole) {
  const row = { ...memberRow("m-me", role, me), server: { ownerId: role === MemberRole.OWNER ? me.id : alice.id } };
  vi.mocked(prisma.member.findFirst).mockResolvedValue(row as never);
  return row;
}

const noCode = (value: unknown) => {
  expect(keys(value)).not.toContain("inviteCode");
  expect(JSON.stringify(value)).not.toContain(CODE);
};
const withCode = (value: unknown) => {
  expect(keys(value)).toContain("inviteCode");
  expect(JSON.stringify(value)).toContain(CODE);
  expect(JSON.stringify(value)).not.toContain("the-column-of-the-first-kind");
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue(me as never);
  vi.mocked(isServerMember).mockResolvedValue(true);
  vi.mocked(prisma.server.findUnique).mockResolvedValue(server as never);
  vi.mocked(prisma.message.groupBy).mockResolvedValue([] as never);
});

describe("GET /api/servers/[id]", () => {
  it("leaves the inviteCode key out for a guest", async () => {
    viewerIs(MemberRole.GUEST);
    const res = await getServer(request("GET"), params({ id: "s1" }));
    expect(res.status).toBe(200);
    noCode(await res.json());
  });

  it.each([MemberRole.OWNER, MemberRole.MODERATOR])("sends the inviteCode to a %s", async (role) => {
    viewerIs(role);
    const res = await getServer(request("GET"), params({ id: "s1" }));
    expect(res.status).toBe(200);
    expect((await res.json()).inviteCode).toBe(CODE);
  });
});

describe("PATCH /api/servers/[id]", () => {
  it("answers the owner with the inviteCode", async () => {
    viewerIs(MemberRole.OWNER);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ ownerId: me.id } as never);
    vi.mocked(prisma.server.update).mockResolvedValue(server as never);
    const res = await patchServer(request("PATCH", { name: "Crew" }), params({ id: "s1" }));
    expect(res.status).toBe(200);
    withCode(await res.json());
  });

  it("refuses a guest and a moderator before any code is read", async () => {
    for (const role of [MemberRole.GUEST, MemberRole.MODERATOR]) {
      viewerIs(role);
      vi.mocked(prisma.server.findUnique).mockResolvedValue({ ownerId: alice.id } as never);
      const res = await patchServer(request("PATCH", { name: "Crew" }), params({ id: "s1" }));
      expect(res.status).toBe(403);
      noCode(await res.json());
    }
  });
});

describe("POST /api/servers", () => {
  it("answers the creator, who is the owner, with the inviteCode", async () => {
    viewerIs(MemberRole.OWNER);
    vi.mocked(prisma.server.create).mockResolvedValue({
      ...server,
      owner: me,
      members: [memberRow("m-me", MemberRole.OWNER, me)],
    } as never);
    const res = await postServer(request("POST", { name: "Crew", isRestricted: false }));
    expect(res.status).toBe(201);
    withCode(await res.json());
  });
});

describe("the server list page", () => {
  const membership = (role: MemberRole) => ({
    ...memberRow("m-me", role, me),
    reads: [],
    notifications: [],
    server: { ...server, _count: { members: 2 }, channels: [{ id: "c1", isPrivate: false, members: [] }] },
  });

  it("gives a guest's row no inviteCode key", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([membership(MemberRole.GUEST)] as never);
    const props = propsOf(await ServersPage({ lang: "en" }));
    expect(JSON.stringify(props)).toContain("Crew");
    noCode(props);
  });

  it.each([MemberRole.OWNER, MemberRole.MODERATOR])("gives a %s's row the inviteCode", async (role) => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([membership(role)] as never);
    withCode(propsOf(await ServersPage({ lang: "en" })));
  });

  it("decides row by row in a list with a guest and a moderator", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      membership(MemberRole.GUEST),
      membership(MemberRole.MODERATOR),
    ] as never);
    const props = propsOf(await ServersPage({ lang: "en" }));
    const rows = (JSON.stringify(props).match(/"inviteCode"/g) ?? []).length;
    expect(rows).toBe(1);
  });
});

describe("the server-rendered chat page", () => {
  const render = async () => {
    vi.mocked(prisma.server.findUnique).mockResolvedValue(server as never);
    // The person's own memberships, read for what is unread: none have messages here
    vi.mocked(prisma.member.findMany).mockResolvedValue([] as never);
    return propsOf(await ServerChatPage({ lang: "en", params: Promise.resolve({ id: "s1", channelId: "c1" }) }));
  };

  it("hands a guest's page no inviteCode key", async () => {
    viewerIs(MemberRole.GUEST);
    const props = await render();
    expect(JSON.stringify(props)).toContain("Crew");
    noCode(props);
  });

  it.each([MemberRole.OWNER, MemberRole.MODERATOR])("hands a %s's page the inviteCode", async (role) => {
    viewerIs(role);
    withCode(await render());
  });
});
