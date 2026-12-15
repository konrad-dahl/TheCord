// @vitest-environment node
// What a server and a channel say about themselves: the server's description (240 characters) and a channel's topic
// (120), checked on the server, stored as cleaned plain text, cleared by an empty text, and refused for anyone but the
// owner. The channel's topic reaches the open clients with the rest of the channel.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => {
  const getAuthenticatedUser = vi.fn();
  return { getAuthenticatedUser, getAcceptedUser: async (headers: Headers) => ({ user: await getAuthenticatedUser(headers), refusal: null }), isServerMember: vi.fn() };
});
vi.mock("@/lib/rbac", () => ({
  getServerMember: vi.fn(),
  canEditServer: vi.fn(),
  canGenerateInvite: vi.fn(async () => false),
  canRenameChannel: vi.fn(),
  canReorderChannels: vi.fn(),
}));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    server: { update: vi.fn(), findUnique: vi.fn() },
    channel: { findMany: vi.fn(), update: vi.fn() },
    member: { findMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { getAuthenticatedUser, isServerMember } from "@/lib/auth";
import { canEditServer, canRenameChannel, canReorderChannels } from "@/lib/rbac";
import { GET as GET_SERVER, PATCH as PATCH_SERVER } from "@/app/api/servers/[id]/route";
import { PATCH as PATCH_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { SERVER_DESCRIPTION_MAX, CHANNEL_TOPIC_MAX } from "@/lib/pictures";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const request = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/api", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const at = new Date("2026-12-14T09:00:00Z");
const owner = { id: "u-owner", name: "Olga", email: "olga@example.test", avatarId: null };
const serverRow = (extra: Record<string, unknown> = {}) => ({
  id: "s1",
  name: "Crew",
  inviteCode: "code",
  isRestricted: false,
  description: null,
  iconId: null,
  owner,
  members: [],
  createdAt: at,
  ...extra,
});
const channelRow = (id: string, position: number, topic: string | null = null) => ({ id, name: id, position, topic, serverId: "s1", createdAt: at });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: owner.id, name: owner.name, email: owner.email } as never);
  vi.mocked(canEditServer).mockResolvedValue(true);
  vi.mocked(canRenameChannel).mockResolvedValue(true);
  vi.mocked(canReorderChannels).mockResolvedValue(true);
  vi.mocked(prisma.$transaction).mockImplementation((async (work: unknown) =>
    typeof work === "function" ? (work as (tx: unknown) => Promise<unknown>)(prisma) : Promise.all(work as Promise<unknown>[])) as never);
});

describe("renaming a server", () => {
  const patch = (body: unknown) => PATCH_SERVER(request("PATCH", body), ctx({ id: "s1" }));

  beforeEach(() => {
    vi.mocked(prisma.server.update).mockImplementation((async ({ data }: { data: Record<string, unknown> }) => serverRow(data)) as never);
  });

  it("tells every open client of the server the new, cleaned name", async () => {
    const seen: RealtimeEvent[] = [];
    const stop = subscribe("s1", (event) => seen.push(event));
    expect((await patch({ name: "  Weekend\u0001  crew " })).status).toBe(200);
    stop();
    expect(seen).toEqual([{ type: "server.updated", name: "Weekend crew" }]);
  });

  it("keeps a joined emoji in the name", async () => {
    const name = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467} crew";
    expect((await patch({ name })).status).toBe(200);
    expect(vi.mocked(prisma.server.update).mock.calls[0][0].data).toEqual({ name });
  });

  it("tells no one when only the description changed, or when the owner is refused", async () => {
    const seen: RealtimeEvent[] = [];
    const stop = subscribe("s1", (event) => seen.push(event));
    await patch({ description: "Hi" });
    vi.mocked(canEditServer).mockResolvedValue(false);
    expect((await patch({ name: "Taken over" })).status).toBe(403);
    stop();
    expect(seen).toEqual([]);
  });
});

describe("the description of a server", () => {
  const patch = (body: unknown) => PATCH_SERVER(request("PATCH", body), ctx({ id: "s1" }));
  const written = () => vi.mocked(prisma.server.update).mock.calls[0][0].data;

  beforeEach(() => {
    vi.mocked(prisma.server.update).mockImplementation((async ({ data }: { data: Record<string, unknown> }) => serverRow(data)) as never);
  });

  it("is saved as plain text and sent back", async () => {
    const res = await patch({ description: "A place for the weekend crew" });
    expect(res.status).toBe(200);
    expect(written()).toEqual({ description: "A place for the weekend crew" });
    expect((await res.json()).description).toBe("A place for the weekend crew");
  });

  it("takes exactly 240 characters and refuses 241", async () => {
    expect((await patch({ description: "x".repeat(SERVER_DESCRIPTION_MAX) })).status).toBe(200);
    const res = await patch({ description: "x".repeat(SERVER_DESCRIPTION_MAX + 1) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Description must be 240 characters or less");
    expect(prisma.server.update).toHaveBeenCalledTimes(1);
  });

  it("counts an emoji as one character", async () => {
    expect((await patch({ description: "😀".repeat(SERVER_DESCRIPTION_MAX) })).status).toBe(200);
    expect((await patch({ description: "😀".repeat(SERVER_DESCRIPTION_MAX + 1) })).status).toBe(400);
  });

  it("is cleared by an empty text, or one of white space only", async () => {
    for (const description of ["", "   \n\t "]) {
      vi.mocked(prisma.server.update).mockClear();
      expect((await patch({ description })).status).toBe(200);
      expect(written()).toEqual({ description: null });
    }
  });

  it("is cleaned before it is stored: control characters, line breaks, direction marks and runs of space", async () => {
    await patch({ description: "  Open\u0001 to\n\nall ‮evil​  text\u0007 " });
    expect(written()).toEqual({ description: "Open to all evil text" });
  });

  it("keeps a joined emoji whole: a family, a flag with its selector, a skin tone", async () => {
    const description = "Family \u{1F468}\u200d\u{1F469}\u200d\u{1F467}, \u{1F3F3}\uFE0F\u200d\u{1F308} and \u{1F44D}\u{1F3FD}\u2764\uFE0F";
    const res = await patch({ description });
    expect(res.status).toBe(200);
    expect(written()).toEqual({ description });
    expect((await res.json()).description).toBe(description);
  });

  it("still replaces a joiner that joins nothing, and is cleared by a text of only joiners", async () => {
    await patch({ description: "\u200dOpen\u200d \u200d to\u200d\u200dall" });
    expect(written()).toEqual({ description: "Open to all" });
    vi.mocked(prisma.server.update).mockClear();
    expect((await patch({ description: "\u200d\u200d \u200d" })).status).toBe(200);
    expect(written()).toEqual({ description: null });
  });

  it("keeps markup as the characters it is, to be shown as text and never run", async () => {
    await patch({ description: '<img src=x onerror="alert(1)"> <script>alert(2)</script>' });
    expect(written()).toEqual({ description: '<img src=x onerror="alert(1)"> <script>alert(2)</script>' });
  });

  it("refuses a description that is not text", async () => {
    for (const description of [5, { a: 1 }, ["x"], true]) expect((await patch({ description })).status).toBe(400);
    expect(prisma.server.update).not.toHaveBeenCalled();
  });

  it("is refused for anyone but the owner", async () => {
    vi.mocked(canEditServer).mockResolvedValue(false);
    expect((await patch({ description: "Mine now" })).status).toBe(403);
    expect(prisma.server.update).not.toHaveBeenCalled();
  });

  it("alone is enough for an update, and a name still needs its own rules", async () => {
    expect((await patch({})).status).toBe(400);
    expect((await patch({ name: "x" })).status).toBe(400);
    expect((await patch({ name: "Crew", description: "Hi" })).status).toBe(200);
  });

  it("comes with the server to its members, with the id of its icon and the id of each member's picture", async () => {
    vi.mocked(isServerMember).mockResolvedValue(true);
    vi.mocked(prisma.server.findUnique).mockResolvedValue(
      serverRow({ description: "Hi", iconId: "icon-1", members: [{ id: "m1", role: "OWNER", createdAt: at, user: { ...owner, avatarId: "pic-1" } }] }) as never,
    );
    const res = await GET_SERVER(request("GET"), ctx({ id: "s1" }));
    const body = await res.json();
    expect(body).toMatchObject({ description: "Hi", iconId: "icon-1" });
    expect(body.members[0]).toMatchObject({ avatarId: "pic-1" });
    expect(JSON.stringify(body)).not.toContain("@example.test");
  });
});

describe("the topic of a channel", () => {
  const patch = (body: unknown) => PATCH_CHANNEL(request("PATCH", body), ctx({ id: "s1", channelId: "c2" }));
  const written = () => vi.mocked(prisma.channel.update).mock.calls.map((c) => [c[0].where.id, c[0].data]);

  beforeEach(() => {
    vi.mocked(prisma.channel.findMany).mockResolvedValue([channelRow("c1", 0), channelRow("c2", 1, "Old topic")] as never);
    vi.mocked(prisma.channel.update).mockImplementation((async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      ...channelRow(where.id, 1),
      ...data,
    })) as never);
  });

  it("is saved as plain text, answered, and published to the open clients of the server", async () => {
    const events: RealtimeEvent[] = [];
    const stop = subscribe("s1", (event) => events.push(event));
    const res = await patch({ topic: "Build photos and route notes" });
    stop();
    expect(res.status).toBe(200);
    expect(written()).toEqual([["c2", { topic: "Build photos and route notes" }]]);
    expect((await res.json()).channel.topic).toBe("Build photos and route notes");
    expect(events).toEqual([expect.objectContaining({ type: "channel.updated", channel: expect.objectContaining({ id: "c2", topic: "Build photos and route notes" }) })]);
  });

  it("takes exactly 120 characters and refuses 121", async () => {
    expect((await patch({ topic: "t".repeat(CHANNEL_TOPIC_MAX) })).status).toBe(200);
    const res = await patch({ topic: "t".repeat(CHANNEL_TOPIC_MAX + 1) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Topic must be 120 characters or less");
    expect(prisma.channel.update).toHaveBeenCalledTimes(1);
  });

  it("is cleared by an empty text", async () => {
    const res = await patch({ topic: "" });
    expect(res.status).toBe(200);
    expect(written()).toEqual([["c2", { topic: null }]]);
    expect((await res.json()).channel.topic).toBeNull();
  });

  it("is cleaned like a description, and markup stays text", async () => {
    await patch({ topic: "  <b>bold</b>\r\n line\u0001  " });
    expect(written()).toEqual([["c2", { topic: "<b>bold</b> line" }]]);
  });

  it("keeps a joined emoji whole: a family, a flag with its selector, a skin tone", async () => {
    const topic = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467} \u{1F3F3}\uFE0F\u200d\u{1F308} \u{1F44D}\u{1F3FD}";
    const res = await patch({ topic });
    expect(res.status).toBe(200);
    expect(written()).toEqual([["c2", { topic }]]);
    expect((await res.json()).channel.topic).toBe(topic);
  });

  it("still replaces a joiner that joins nothing, and the other invisible characters, in a topic", async () => {
    await patch({ topic: "\u200dplans\u200d \u202eand\u200b\u200dmore\u200d" });
    expect(written()).toEqual([["c2", { topic: "plans and more" }]]);
  });

  it("writes nothing when the topic is the one the channel has", async () => {
    const res = await patch({ topic: "Old topic" });
    expect(res.status).toBe(200);
    expect(prisma.channel.update).not.toHaveBeenCalled();
  });

  it("is refused for anyone but the owner", async () => {
    vi.mocked(canRenameChannel).mockResolvedValue(false);
    const res = await patch({ topic: "Mine now" });
    expect(res.status).toBe(403);
    expect(prisma.channel.update).not.toHaveBeenCalled();
  });

  it("goes with a rename in one write", async () => {
    await patch({ name: "gear", topic: "All of it" });
    expect(written()).toEqual([["c2", { name: "gear", topic: "All of it" }]]);
  });
});
