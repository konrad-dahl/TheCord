// @vitest-environment node
// The data of every chat screen as JSON (/api/chat/*, lib/chat-page-data): one test group per endpoint, each proving that a
// visitor with no session is refused (401) and that no data is read, that a session with no second factor or no terms gets the
// kind the client draws and no data of the screen, and the shape of the answer. The old pages call the same loaders (the
// last group reads their source). Only the session, the database and the rules around it are faked; the loaders run.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";

const state = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  step: "ok" as "ok" | "enrol" | "verify",
  impersonated: false,
  exempt: false,
  wayIn: false,
}));
// Whether the chat cookie was given less than a minute ago is the cookie's to say (lib/chat-session, tested there); the answers carry it
vi.mock("@/lib/chat-session", () => ({ wayInJustRan: () => state.wayIn }));

vi.mock("@/lib/auth", () => ({
  getChatPageUser: async () => ({ user: state.user, refusal: null }),
  getAuthenticatedUser: async () => state.user,
}));
vi.mock("@/lib/second-factor/gate", async () => ({
  secondFactorGate: async () => ({ step: state.step, session: { impersonated: state.impersonated }, proof: null }),
  secondFactorUnavailable: () => new Response(null, { status: 503 }),
}));
vi.mock("@/lib/second-factor/config", () => ({ secondFactorExempt: () => state.exempt }));
vi.mock("@/lib/second-factor/store", () => ({ factorStatus: vi.fn(async () => ({ totp: true, passkeys: 2, backupCodesLeft: 4 })) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    server: { findUnique: vi.fn() },
    member: { findMany: vi.fn(async () => []) },
    message: { findFirst: vi.fn(async () => null) },
    timeout: { findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn() },
    joinRequest: { findMany: vi.fn(async () => []) },
    ban: { findMany: vi.fn(async () => []) },
    auditEntry: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  },
}));
vi.mock("@/lib/rbac", () => ({ getServerMember: vi.fn(), canGenerateInvite: vi.fn(async () => false), roleCanShareInvite: (role: string) => role !== "GUEST" }));
vi.mock("@/lib/moderation-db", async () => ({
  ...(await vi.importActual<object>("@/lib/moderation-db")),
  getBan: vi.fn(async () => null),
  getActiveTimeout: vi.fn(async () => null),
}));
vi.mock("@/lib/channel-access", () => ({ listReadableChannels: vi.fn(async () => []) }));
vi.mock("@/lib/blocks", () => ({ blockedIdsOf: vi.fn(async () => []) }));
vi.mock("@/lib/reports", () => ({ openReportCount: vi.fn(async () => 0), loadQueue: vi.fn(async () => []) }));
vi.mock("@/lib/unread", async () => ({
  ...(await vi.importActual<object>("@/lib/unread")),
  unreadByChannel: vi.fn(async () => new Map()),
}));
vi.mock("@/lib/direct", async () => ({
  ...(await vi.importActual<object>("@/lib/direct")),
  unreadTotal: vi.fn(async () => 3),
  listConversations: vi.fn(async () => []),
  findConversationFor: vi.fn(),
  mayMessage: vi.fn(async () => true),
}));

import { prisma } from "@/lib/prisma";
import { getServerMember, canGenerateInvite } from "@/lib/rbac";
import { getBan, getActiveTimeout } from "@/lib/moderation-db";
import { loadQueue } from "@/lib/reports";
import { listReadableChannels } from "@/lib/channel-access";
import { findConversationFor, listConversations, unreadTotal } from "@/lib/direct";
import { TERMS_VERSION, E2EE_TERMS_VERSION } from "@/lib/terms";
import { GET as ME } from "@/app/api/chat/me/route";
import { GET as SERVERS } from "@/app/api/chat/servers/route";
import { GET as SERVER } from "@/app/api/chat/servers/[id]/route";
import { GET as SETTINGS } from "@/app/api/chat/servers/[id]/settings/route";
import { GET as REPORTS } from "@/app/api/chat/servers/[id]/reports/route";
import { GET as CHANNEL } from "@/app/api/chat/servers/[id]/channels/[channelId]/route";
import { GET as CONVERSATIONS } from "@/app/api/chat/conversations/route";
import { GET as CONVERSATION } from "@/app/api/chat/conversations/[id]/route";

const at = new Date("2026-12-14T09:00:00Z");
const person = (termsVersion: string | null = TERMS_VERSION) => ({
  id: "u-me",
  clerkId: "user_me",
  email: "me@example.test",
  name: "Me",
  avatarId: null,
  createdAt: at,
  termsVersion,
  termsAcceptedAt: at,
});
const channelRow = (id: string, position: number, extra: Record<string, unknown> = {}) => ({ id, name: id, position, topic: null, isPrivate: false, kind: "TEXT", serverId: "s1", createdAt: at, ...extra });
const serverRow = (extra: Record<string, unknown> = {}) => ({
  id: "s1",
  name: "Guild",
  nameSealed: null,
  description: "A place",
  iconId: null,
  isRestricted: false,
  e2eeEnabledAt: null,
  members: [
    { id: "m-me", role: "OWNER", userId: "u-me", serverId: "s1", createdAt: at, user: { id: "u-me", name: "Me", email: "me@example.test", avatarId: null } },
    { id: "m-2", role: "MEMBER", userId: "u-2", serverId: "s1", createdAt: at, user: { id: "u-2", name: null, email: "two@example.test", avatarId: "a2" } },
  ],
  invites: [],
  ...extra,
});
const membership = (serverId: string, extra: Record<string, unknown> = {}) => ({
  id: `m-${serverId}`,
  userId: "u-me",
  serverId,
  role: "OWNER",
  createdAt: at,
  reads: [],
  notifications: [{ channelId: null, level: "MENTIONS" }, { channelId: "hidden", level: "MUTED" }, { channelId: "c1", level: "ALL" }],
  server: { id: serverId, name: `Server ${serverId}`, nameSealed: null, iconId: null, description: null, isRestricted: false, _count: { members: 2 }, channels: [], invites: [] },
  ...extra,
});

const get = (url: string) => new NextRequest(`http://localhost${url}`);
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
type Call = () => Promise<Response>;
const screens: [string, Call][] = [
  ["GET /api/chat/me", () => ME(get("/api/chat/me"))],
  ["GET /api/chat/servers", () => SERVERS(get("/api/chat/servers"))],
  ["GET /api/chat/servers/[id]", () => SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))],
  ["GET /api/chat/servers/[id]/channels/[channelId]", () => CHANNEL(get("/api/chat/servers/s1/channels/c1"), ctx({ id: "s1", channelId: "c1" }))],
  ["GET /api/chat/servers/[id]/settings", () => SETTINGS(get("/api/chat/servers/s1/settings"), ctx({ id: "s1" }))],
  ["GET /api/chat/servers/[id]/reports", () => REPORTS(get("/api/chat/servers/s1/reports"), ctx({ id: "s1" }))],
  ["GET /api/chat/conversations", () => CONVERSATIONS(get("/api/chat/conversations"))],
  ["GET /api/chat/conversations/[id]", () => CONVERSATION(get("/api/chat/conversations/cv1"), ctx({ id: "cv1" }))],
];
const dataScreens = screens.filter(([name]) => name !== "GET /api/chat/me");

function touchedData(): boolean {
  const calls = [
    prisma.server.findUnique, prisma.member.findMany, prisma.message.findFirst, prisma.timeout.findMany, prisma.user.findUnique,
    getServerMember, getBan, listReadableChannels, findConversationFor, listConversations, loadQueue,
    prisma.joinRequest.findMany, prisma.ban.findMany, prisma.auditEntry.findMany,
  ];
  return calls.some((fn) => vi.mocked(fn).mock.calls.length > 0);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.user = person();
  state.step = "ok";
  state.impersonated = false;
  state.wayIn = false;
  state.exempt = false;
  vi.mocked(prisma.member.findMany).mockResolvedValue([]);
  vi.mocked(listReadableChannels).mockResolvedValue([]);
  vi.mocked(getServerMember).mockResolvedValue(null);
  vi.mocked(canGenerateInvite).mockResolvedValue(false);
  vi.mocked(getBan).mockResolvedValue(null);
  vi.mocked(getActiveTimeout).mockResolvedValue(null);
  vi.mocked(prisma.server.findUnique).mockReset();
  vi.mocked(prisma.joinRequest.findMany).mockResolvedValue([]);
  vi.mocked(prisma.ban.findMany).mockResolvedValue([]);
  vi.mocked(prisma.auditEntry.findMany).mockResolvedValue([]);
  vi.mocked(prisma.auditEntry.findFirst).mockResolvedValue(null);
  vi.mocked(loadQueue).mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe.each(screens)("%s", (_name, call) => {
  it("refuses a visitor with no session (401) and reads nothing", async () => {
    state.user = null;
    const response = await call();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
    expect(touchedData()).toBe(false);
    expect(unreadTotal).not.toHaveBeenCalled();
  });
});

describe.each(dataScreens)("%s: the gates in front of the data", (_name, call) => {
  it.each(["enrol", "verify"] as const)("a session at the step %s is kind factorNeeded, with the factors, and no data is read", async (step) => {
    state.step = step;
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ kind: "factorNeeded", step, impersonated: false, wayInJustRan: false, totp: true, passkeys: 2 });
    expect(touchedData()).toBe(false);
  });

  it("says whether the way in of the chat origin ran less than a minute ago, so the client draws the check and does not go round again", async () => {
    state.step = "verify";
    expect((await (await call()).json()).wayInJustRan).toBe(false);
    state.wayIn = true;
    expect(await (await call()).json()).toMatchObject({ kind: "factorNeeded", step: "verify", wayInJustRan: true });
  });

  it("an impersonated session is factorNeeded and says so", async () => {
    state.step = "verify";
    state.impersonated = true;
    expect(await (await call()).json()).toMatchObject({ kind: "factorNeeded", impersonated: true });
  });

  it("a person who has not accepted the terms is kind termsNeeded and no data is read", async () => {
    state.user = person(null);
    expect(await (await call()).json()).toEqual({ kind: "termsNeeded", acceptedVersion: null, currentVersion: TERMS_VERSION });
    state.user = person("2026-12-01");
    expect(await (await call()).json()).toEqual({ kind: "termsNeeded", acceptedVersion: "2026-12-01", currentVersion: TERMS_VERSION });
    expect(touchedData()).toBe(false);
  });

  it("the second factor comes before the terms", async () => {
    state.step = "verify";
    state.user = person(null);
    expect((await (await call()).json()).kind).toBe("factorNeeded");
  });

  it("the terms in force are the encrypted service's with the switch on", async () => {
    vi.stubEnv("E2EE_ENABLED", "true");
    expect(await (await call()).json()).toEqual({ kind: "termsNeeded", acceptedVersion: TERMS_VERSION, currentVersion: E2EE_TERMS_VERSION });
  });
});

describe("GET /api/chat/me", () => {
  it("is the person, the step, the terms, the unread total and the factors", async () => {
    const response = await ME(get("/api/chat/me"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { id: "u-me", name: "Me", avatarId: null, email: "me@example.test" },
      secondFactor: { step: "ok", impersonated: false, wayInJustRan: false },
      mainOrigin: "https://thecord.konradsystems.se",
      terms: { accepted: true, acceptedVersion: TERMS_VERSION, currentVersion: TERMS_VERSION },
      unreadTotal: 3,
      factors: { totp: true, passkeys: 2, backupCodesLeft: 4 },
    });
  });

  it("tells the client the main origin (the site's own address when the split is off, MAIN_ORIGIN when it is on) and whether the way in just ran", async () => {
    expect((await (await ME(get("/api/chat/me"))).json()).mainOrigin).toBe("https://thecord.konradsystems.se");
    vi.stubEnv("E2EE_ENABLED", "true");
    vi.stubEnv("CHAT_ORIGIN", "https://chat.example.test");
    vi.stubEnv("MAIN_ORIGIN", "https://main.example.test");
    state.wayIn = true;
    const body = await (await ME(get("/api/chat/me"))).json();
    expect(body.mainOrigin).toBe("https://main.example.test");
    expect(body.secondFactor.wayInJustRan).toBe(true);
  });

  it("answers a person who has not shown the second factor or accepted the terms (that is what it tells them), with no unread total", async () => {
    state.step = "verify";
    const verify = await (await ME(get("/api/chat/me"))).json();
    expect(verify.secondFactor).toEqual({ step: "verify", impersonated: false, wayInJustRan: false });
    expect(verify.unreadTotal).toBeNull();
    expect(verify.factors).toEqual({ totp: true, passkeys: 2, backupCodesLeft: 4 });

    state.step = "ok";
    state.user = person(null);
    const terms = await (await ME(get("/api/chat/me"))).json();
    expect(terms.terms).toEqual({ accepted: false, acceptedVersion: null, currentVersion: TERMS_VERSION });
    expect(terms.unreadTotal).toBeNull();
    expect(unreadTotal).not.toHaveBeenCalled();
  });

  it("has no factor status when the second factor is switched off for the process", async () => {
    state.exempt = true;
    expect((await (await ME(get("/api/chat/me"))).json()).factors).toBeNull();
  });

  it("counts an unread total that cannot be read as 0, as the frame always did", async () => {
    vi.mocked(unreadTotal).mockRejectedValueOnce(new Error("db"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await (await ME(get("/api/chat/me"))).json()).unreadTotal).toBe(0);
  });
});

describe("GET /api/chat/servers", () => {
  it("is the person's servers, the one with the newest message first, with the first name", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      membership("s1", { createdAt: new Date("2026-12-10T00:00:00Z") }),
      membership("s2", { createdAt: new Date("2026-12-12T00:00:00Z"), role: "GUEST" }),
    ] as never);
    const body = await (await SERVERS(get("/api/chat/servers"))).json();
    expect(body.kind).toBe("ok");
    expect(body.firstName).toBe("Me");
    expect(body.servers.map((s: { id: string }) => s.id)).toEqual(["s2", "s1"]);
    expect(body.servers[1]).toEqual({
      id: "s1",
      name: "Server s1",
      inviteCode: null,
      inviteExpiresAt: null,
      inviteMaxUses: null,
      inviteUses: 0,
      isRestricted: false,
      description: null,
      iconId: null,
      memberCount: 2,
      role: "OWNER",
      unread: false,
      mentions: 0,
      last: null,
      encrypted: false,
    });
    // a guest's row has no invite fields at all
    expect(body.servers[0]).not.toHaveProperty("inviteCode");
  });

  it("is an empty list for a person with no servers", async () => {
    expect(await (await SERVERS(get("/api/chat/servers"))).json()).toEqual({ kind: "ok", viewerId: "u-me", firstName: "Me", servers: [] });
  });

  it("a server on end-to-end encryption is listed with an empty name and its sealed name: the row's id is never sent as a name", async () => {
    const sealed = Uint8Array.from({ length: 40 }, (_, i) => i + 3);
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      membership("s1", { server: { ...membership("s1").server, name: "row-id-of-server", nameSealed: sealed } }),
      membership("s2"),
    ] as never);
    const body = await (await SERVERS(get("/api/chat/servers"))).json();
    const byId = Object.fromEntries(body.servers.map((s: { id: string }) => [s.id, s]));
    expect(byId.s1.name).toBe("");
    expect(byId.s1.nameSealed).toBe(Buffer.from(sealed).toString("base64url"));
    expect(byId.s2.name).toBe("Server s2");
    expect(byId.s2).not.toHaveProperty("nameSealed");
    expect(JSON.stringify(body)).not.toContain("row-id-of-server");
  });

  it("words the newest message in the language asked for", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([membership("s1")] as never);
    vi.mocked(prisma.message.findFirst).mockResolvedValue({ content: "hello   there", sentAt: new Date(Date.now() - 3 * 3_600_000), member: { user: { id: "u-2", name: "Two", email: "t@e.test", avatarId: null } } } as never);
    const sv = (await (await SERVERS(get("/api/chat/servers"))).json()).servers[0].last;
    const en = (await (await SERVERS(get("/api/chat/servers?lang=en"))).json()).servers[0].last;
    expect(sv).toMatchObject({ author: "Two", text: "hello there" });
    expect(en).toMatchObject({ author: "Two", text: "hello there" });
    expect(sv.ago).not.toBe(en.ago);
  });
});

describe("GET /api/chat/servers/[id] and its channel", () => {
  const open = (extra: Record<string, unknown> = {}) => {
    vi.mocked(getServerMember).mockResolvedValue({ id: "m-me", role: MemberRole.OWNER } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue(serverRow(extra) as never);
    vi.mocked(listReadableChannels).mockResolvedValue([channelRow("c2", 1), channelRow("c1", 0)] as never);
    vi.mocked(prisma.member.findMany).mockResolvedValue([membership("s1"), membership("s2")] as never);
  };

  it("offers voice only where there are calls, and has no word on whether they are encrypted: the client knows that itself", async () => {
    const page = async () => (await CHANNEL(get("/api/chat/servers/s1/channels/c1"), ctx({ id: "s1", channelId: "c1" }))).json();
    open();
    expect(await page()).toMatchObject({ kind: "ok", voiceAvailable: false });
    for (const [name, value] of [["LIVEKIT_URL", "wss://voice.example.test"], ["LIVEKIT_API_KEY", "k"], ["LIVEKIT_API_SECRET", "s"], ["E2EE_ENABLED", "true"]]) vi.stubEnv(name, value);
    state.user = person(E2EE_TERMS_VERSION);
    const data = await page();
    expect(data).toMatchObject({ kind: "ok", voiceAvailable: true });
    expect(Object.keys(data).filter((key) => /voice/i.test(key))).toEqual(["voiceAvailable"]);
  });

  it("a channel's address is the page's data, in the shape the workspace takes", async () => {
    open();
    vi.mocked(canGenerateInvite).mockResolvedValue(true);
    const response = await CHANNEL(get("/api/chat/servers/s1/channels/c1"), ctx({ id: "s1", channelId: "c1" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      kind: "ok",
      encrypted: false,
      serverId: "s1",
      channelId: "c1",
      server: { id: "s1", name: "Guild", nameSealed: null, description: "A place", iconId: null, isRestricted: false, legacyFrozen: false },
      viewer: { id: "u-me", name: "Me", avatarId: null },
      member: { id: "m-me", role: "OWNER" },
      otherMentions: 0,
      moderates: true,
      openReports: 0,
      timeouts: {},
      ownTimeout: null,
      blockedIds: [],
      linkedMessageId: null,
      voiceAvailable: false,
      invite: { code: null, expiresAt: null, maxUses: null, uses: 0 },
      // the channel the person cannot read has no entry, and the server's default stays
      notifications: { server: "MENTIONS", channels: { c1: "ALL" } },
    });
    expect(body.channels.map((c: { id: string }) => c.id)).toEqual(["c2", "c1"]);
    expect(body.channels[0]).toMatchObject({ id: "c2", name: "c2", position: 1, isPrivate: false, kind: "TEXT", serverId: "s1", createdAt: at.toISOString() });
    expect(body.unread).toEqual({ c2: { unread: false, mentions: 0 }, c1: { unread: false, mentions: 0 } });
    expect(body.members).toEqual([
      { id: "m-me", role: "OWNER", userId: "u-me", serverId: "s1", createdAt: at.toISOString(), user: { id: "u-me", name: "Me", avatarId: null } },
      { id: "m-2", role: "MEMBER", userId: "u-2", serverId: "s1", createdAt: at.toISOString(), user: { id: "u-2", name: "two", avatarId: "a2" } },
    ]);
    expect(JSON.stringify(body)).not.toContain("example.test");
    expect(body.rail.map((r: { id: string }) => r.id)).toEqual(["s1", "s2"]);
  });

  it("the server's own address redirects to its first listed channel, in the language asked for", async () => {
    open();
    expect(await (await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))).json()).toEqual({ kind: "redirect", target: "/servers/s1/c2" });
    expect(await (await SERVER(get("/api/chat/servers/s1?lang=en"), ctx({ id: "s1" }))).json()).toEqual({ kind: "redirect", target: "/en/servers/s1/c2" });
  });

  it("the server's own address of a server with no readable channel is ok with no channel open", async () => {
    open();
    vi.mocked(listReadableChannels).mockResolvedValue([]);
    expect(await (await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))).json()).toMatchObject({ kind: "ok", channelId: null, channels: [] });
  });

  it("a channel the server does not have, or the person does not read, is notFound", async () => {
    open();
    expect(await (await CHANNEL(get("/api/chat/servers/s1/channels/nope"), ctx({ id: "s1", channelId: "nope" }))).json()).toEqual({ kind: "notFound", what: "channel" });
  });

  it("a server that is gone is notFound for the server", async () => {
    open();
    vi.mocked(prisma.server.findUnique).mockResolvedValue(null);
    expect(await (await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))).json()).toEqual({ kind: "notFound", what: "server" });
  });

  it("a person who is not a member is noAccess, and reads nothing of the server", async () => {
    const response = await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }));
    expect(await response.json()).toEqual({ kind: "noAccess" });
    expect(listReadableChannels).not.toHaveBeenCalled();
  });

  it("a banned person is told why, with the server's name", async () => {
    vi.mocked(getBan).mockResolvedValue({ reason: "spam" } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "Guild", nameSealed: null } as never);
    expect(await (await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))).json()).toEqual({ kind: "banned", serverName: "Guild", nameSealed: false, reason: "spam" });
  });

  it("a ban on a server that is gone is noAccess", async () => {
    vi.mocked(getBan).mockResolvedValue({ reason: "spam" } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue(null);
    expect(await (await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))).json()).toEqual({ kind: "noAccess" });
  });

  it("reads ?m= as a message id only when it has the shape of one, and only on a channel's address", async () => {
    open();
    const link = async (query: string) => (await (await CHANNEL(get(`/api/chat/servers/s1/channels/c1${query}`), ctx({ id: "s1", channelId: "c1" }))).json()).linkedMessageId;
    expect(await link("?m=msg_1")).toBe("msg_1");
    expect(await link("?m=not%20an%20id")).toBeNull();
    expect(await link("")).toBeNull();
    const own = await (await SERVER(get("/api/chat/servers/s1?m=msg_1"), ctx({ id: "s1" }))).json();
    expect(own.kind).toBe("redirect");
  });

  it("a member who is not a moderator sees no invite, no open reports and no timeouts, and the time-out they are under", async () => {
    open();
    vi.mocked(getServerMember).mockResolvedValue({ id: "m-me", role: MemberRole.MEMBER } as never);
    vi.mocked(getActiveTimeout).mockResolvedValue({ until: new Date("2027-01-01T00:00:00Z"), reason: "calm down" } as never);
    const body = await (await CHANNEL(get("/api/chat/servers/s1/channels/c1"), ctx({ id: "s1", channelId: "c1" }))).json();
    expect(body).toMatchObject({ invite: null, moderates: false, openReports: 0, timeouts: {}, ownTimeout: { until: "2027-01-01T00:00:00.000Z", reason: "calm down" } });
    expect(prisma.timeout.findMany).not.toHaveBeenCalled();
  });

  it("sealed names pass through unchanged: the sealed bytes as base64url, the plain name never sent, the rail's sealed entries empty", async () => {
    vi.stubEnv("E2EE_ENABLED", "true");
    state.user = person(E2EE_TERMS_VERSION);
    const sealed = Uint8Array.from({ length: 40 }, (_, i) => i + 1);
    const other = Uint8Array.from({ length: 40 }, (_, i) => 200 - i);
    open({ name: "row-id-of-server", nameSealed: sealed });
    vi.mocked(listReadableChannels).mockResolvedValue([channelRow("c1", 0, { name: "row-id-of-channel", nameSealed: other })] as never);
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      membership("s1", { server: { ...membership("s1").server, name: "row-id-of-server", nameSealed: sealed } }),
      membership("s2"),
    ] as never);
    const body = await (await CHANNEL(get("/api/chat/servers/s1/channels/c1"), ctx({ id: "s1", channelId: "c1" }))).json();
    expect(body.encrypted).toBe(true);
    expect(body.server.nameSealed).toBe(Buffer.from(sealed).toString("base64url"));
    expect(body.server.name).toBe("");
    expect(body.channels[0].nameSealed).toBe(Buffer.from(other).toString("base64url"));
    expect(body.rail).toEqual([
      { id: "s1", name: "", nameSealed: Buffer.from(sealed).toString("base64url"), iconId: null, unread: false, mentions: 0 },
      { id: "s2", name: "Server s2", iconId: null, unread: false, mentions: 0 },
    ]);
    expect(body.otherMentions).toBe(0);
    expect(JSON.stringify(body)).not.toContain("row-id-of-server");
  });

  it("a banned person of a sealed server is not given the row's id as its name", async () => {
    vi.stubEnv("E2EE_ENABLED", "true");
    state.user = person(E2EE_TERMS_VERSION);
    vi.mocked(getBan).mockResolvedValue({ reason: "spam" } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "row-id", nameSealed: new Uint8Array(40) } as never);
    expect(await (await SERVER(get("/api/chat/servers/s1"), ctx({ id: "s1" }))).json()).toEqual({ kind: "banned", serverName: "", nameSealed: true, reason: "spam" });
  });

  it("an id the database cannot look up is 404, as everywhere", async () => {
    expect((await SERVER(get("/api/chat/servers/a"), ctx({ id: "a\u0000b" }))).status).toBe(404);
  });
});

describe("GET /api/chat/servers/[id]/settings", () => {
  const settings = (query = "") => SETTINGS(get(`/api/chat/servers/s1/settings${query}`), ctx({ id: "s1" }));
  const as = (role: MemberRole) =>
    vi.mocked(getServerMember).mockResolvedValue({ id: "m-me", role, serverId: "s1", server: { id: "s1", name: "Guild", iconId: "i1", description: "A place", requireApproval: true, e2eeEnabledAt: null, legacyPurgedAt: null } } as never);
  const auditRow = (id: string, minute: number) => ({
    id, action: "KICK", reason: "Rude", durationSeconds: null, role: null, createdAt: new Date(at.getTime() - minute * 60_000),
    actor: { id: "u-me", name: "Me", email: "me@example.test", avatarId: null }, target: null,
  });

  it("is the owner's page: the forms' data, the log, the waiting people and the bans, with the lift offered only for a lower role", async () => {
    as(MemberRole.OWNER);
    vi.mocked(prisma.member.findMany).mockResolvedValue([{ id: "m-2", userId: "u-2", user: { id: "u-2", name: "Two", email: "two@example.test", avatarId: "a2" } }] as never);
    vi.mocked(prisma.joinRequest.findMany).mockResolvedValue([{ createdAt: at, user: { id: "u-3", name: "Three", email: "three@example.test", avatarId: null } }] as never);
    vi.mocked(prisma.auditEntry.findMany).mockResolvedValue([auditRow("e1", 1)] as never);
    vi.mocked(prisma.ban.findMany).mockResolvedValue([
      { id: "b1", userId: "u-4", role: "MODERATOR", reason: "Spam", createdAt: at, user: { id: "u-4", name: "Four", email: "four@example.test", avatarId: null } },
      { id: "b2", userId: "u-5", role: "OWNER", reason: "Old", createdAt: at, user: { id: "u-5", name: "Five", email: "five@example.test", avatarId: null } },
    ] as never);
    const response = await settings();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      kind: "ok",
      serverId: "s1",
      server: { name: "Guild", iconId: "i1", description: "A place", requireApproval: true },
      role: "OWNER",
      transferCandidates: [{ id: "u-2", name: "Two", avatarId: "a2" }],
      pending: [{ userId: "u-3", name: "Three", avatarId: null, requestedAt: at.toISOString() }],
      audit: { entries: [{ id: "e1", action: "KICK", reason: "Rude", actor: { id: "u-me", name: "Me" }, target: null }], nextBefore: null },
      before: null,
      bans: [{ id: "b1", userId: "u-4", reason: "Spam", canUnban: true }, { id: "b2", userId: "u-5", canUnban: false }],
      cutover: null,
    });
    expect(JSON.stringify(body)).not.toContain("example.test");
  });

  it("a moderator gets no transfer candidates (the members are not even read), and the log is theirs", async () => {
    as(MemberRole.MODERATOR);
    const body = await (await settings()).json();
    expect(body).toMatchObject({ kind: "ok", role: "MODERATOR", transferCandidates: [] });
    expect(prisma.member.findMany).not.toHaveBeenCalled();
  });

  it("pages the log with before: the cursor is this server's entry, and the answer says which page it is", async () => {
    as(MemberRole.MODERATOR);
    vi.mocked(prisma.auditEntry.findFirst).mockResolvedValue({ createdAt: at, id: "e5" } as never);
    await settings("?before=e5");
    expect(prisma.auditEntry.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "e5", serverId: "s1" } }));
    expect((await (await settings("?before=e5")).json()).before).toBe("e5");
    expect((await (await settings()).json()).before).toBeNull();
  });

  it("a guest and a stranger are noAccess and nothing of the page is read", async () => {
    as(MemberRole.GUEST);
    expect(await (await settings()).json()).toEqual({ kind: "noAccess" });
    vi.mocked(getServerMember).mockResolvedValue(null as never);
    expect(await (await settings()).json()).toEqual({ kind: "noAccess" });
    for (const read of [prisma.member.findMany, prisma.joinRequest.findMany, prisma.auditEntry.findMany, prisma.ban.findMany]) expect(read).not.toHaveBeenCalled();
  });

  it("a person the server banned reads why, and a sealed server's name is not sent", async () => {
    vi.mocked(getBan).mockResolvedValue({ reason: "Rules" } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "Guild", nameSealed: null } as never);
    expect(await (await settings()).json()).toEqual({ kind: "banned", serverName: "Guild", nameSealed: false, reason: "Rules" });
    vi.stubEnv("E2EE_ENABLED", "true");
    state.user = person(E2EE_TERMS_VERSION);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "s1", nameSealed: Buffer.from("x") } as never);
    expect(await (await settings()).json()).toEqual({ kind: "banned", serverName: "", nameSealed: true, reason: "Rules" });
  });

  it("an id that is not storable is a 404 and nothing is read", async () => {
    const response = await SETTINGS(get("/api/chat/servers/a%00b/settings"), ctx({ id: "a\u0000b" }));
    expect(response.status).toBe(404);
    expect(getServerMember).not.toHaveBeenCalled();
  });
});

describe("GET /api/chat/servers/[id]/reports", () => {
  const reports = (query = "") => REPORTS(get(`/api/chat/servers/s1/reports${query}`), ctx({ id: "s1" }));
  const as = (role: MemberRole | null) => vi.mocked(getServerMember).mockResolvedValue((role ? { id: "m-me", role, serverId: "s1" } : null) as never);
  const row = { id: "r1", reason: "SPAM", note: null, createdAt: at.toISOString(), handledAt: null, handledBy: null, reporter: "Two", target: { id: "u-2", name: "Two", avatarId: null }, text: "t", kind: "message", messageGone: false };

  it("is the open queue of the server, with its name, for a moderator", async () => {
    as(MemberRole.MODERATOR);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "Guild" } as never);
    vi.mocked(loadQueue).mockResolvedValue([row] as never);
    const body = await (await reports()).json();
    expect(body).toEqual({ kind: "ok", serverId: "s1", viewerId: "u-me", serverName: "Guild", nameSealed: null, showHandled: false, reports: [row] });
    expect(loadQueue).toHaveBeenCalledWith({ serverId: "s1" }, "u-me", false);
  });

  it("a server on end-to-end encryption is sent with an empty name and its sealed name, never the row's id", async () => {
    as(MemberRole.OWNER);
    const sealed = Uint8Array.from({ length: 40 }, (_, i) => i + 5);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "row-id-of-server", nameSealed: sealed } as never);
    vi.mocked(loadQueue).mockResolvedValue([] as never);
    const body = await (await reports()).json();
    expect(body).toMatchObject({ serverName: "", nameSealed: Buffer.from(sealed).toString("base64url"), viewerId: "u-me" });
    expect(JSON.stringify(body)).not.toContain("row-id-of-server");
  });

  it("show=handled is the handled queue, and any other value is the open one", async () => {
    as(MemberRole.OWNER);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "Guild" } as never);
    expect((await (await reports("?show=handled")).json()).showHandled).toBe(true);
    expect(loadQueue).toHaveBeenLastCalledWith({ serverId: "s1" }, "u-me", true);
    expect((await (await reports("?show=all")).json()).showHandled).toBe(false);
    expect(loadQueue).toHaveBeenLastCalledWith({ serverId: "s1" }, "u-me", false);
  });

  it("a guest and a stranger are noAccess and no report is read", async () => {
    as(MemberRole.GUEST);
    expect(await (await reports()).json()).toEqual({ kind: "noAccess" });
    as(null);
    expect(await (await reports()).json()).toEqual({ kind: "noAccess" });
    expect(loadQueue).not.toHaveBeenCalled();
  });

  it("a person the server banned reads why", async () => {
    as(null);
    vi.mocked(getBan).mockResolvedValue({ reason: "Rules" } as never);
    vi.mocked(prisma.server.findUnique).mockResolvedValue({ name: "Guild", nameSealed: null } as never);
    expect(await (await reports()).json()).toEqual({ kind: "banned", serverName: "Guild", nameSealed: false, reason: "Rules" });
    expect(loadQueue).not.toHaveBeenCalled();
  });
});

describe("GET /api/chat/conversations and one conversation", () => {
  const summary = { id: "cv1", other: { id: "u-2", name: "Two", avatarId: null }, last: { excerpt: "hi", sentAt: at.toISOString(), authorId: "u-2" }, unread: 1 };

  it("the list's own address has the conversations and no conversation open", async () => {
    vi.mocked(listConversations).mockResolvedValue([summary] as never);
    vi.mocked(prisma.member.findMany).mockResolvedValue([membership("s1")] as never);
    const body = await (await CONVERSATIONS(get("/api/chat/conversations"))).json();
    expect(body).toMatchObject({
      kind: "ok",
      encrypted: false,
      viewer: { id: "u-me", name: "Me", avatarId: null },
      conversations: [summary],
      active: null,
      blockedIds: [],
      rail: [{ id: "s1", name: "Server s1", iconId: null, unread: false, mentions: 0 }],
    });
    expect(typeof body.now).toBe("string");
  });

  it("the rail of the messages page sends a sealed server's name as empty with the sealed bytes, whether or not the switch is on", async () => {
    const sealed = Uint8Array.from({ length: 40 }, (_, i) => i + 9);
    vi.mocked(listConversations).mockResolvedValue([] as never);
    vi.mocked(prisma.member.findMany).mockResolvedValue([membership("s1", { server: { ...membership("s1").server, name: "row-id-of-server", nameSealed: sealed } })] as never);
    const body = await (await CONVERSATIONS(get("/api/chat/conversations"))).json();
    expect(body.rail).toEqual([{ id: "s1", name: "", nameSealed: Buffer.from(sealed).toString("base64url"), iconId: null, unread: false, mentions: 0 }]);
    expect(JSON.stringify(body)).not.toContain("row-id-of-server");
  });

  it("a conversation of the person's is open, with the other person in the public shape and whether they may send", async () => {
    vi.mocked(findConversationFor).mockResolvedValue({ id: "cv1", userOneId: "u-me", userTwoId: "u-2" } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "u-2", name: "Two", email: "two@example.test", avatarId: null } as never);
    const body = await (await CONVERSATION(get("/api/chat/conversations/cv1"), ctx({ id: "cv1" }))).json();
    expect(body.active).toEqual({ id: "cv1", other: { id: "u-2", name: "Two", avatarId: null }, canSend: true });
    expect(JSON.stringify(body)).not.toContain("example.test");
    expect(findConversationFor).toHaveBeenCalledWith("u-me", "cv1");
  });

  it("a conversation that is not the person's, or does not exist, is notFound", async () => {
    vi.mocked(findConversationFor).mockResolvedValue(null as never);
    expect(await (await CONVERSATION(get("/api/chat/conversations/cv9"), ctx({ id: "cv9" }))).json()).toEqual({ kind: "notFound", what: "conversation" });
  });

  it("a conversation whose other person is gone is open with no one to write to", async () => {
    vi.mocked(findConversationFor).mockResolvedValue({ id: "cv1", userOneId: "u-me", userTwoId: null } as never);
    const body = await (await CONVERSATION(get("/api/chat/conversations/cv1"), ctx({ id: "cv1" }))).json();
    expect(body.active).toEqual({ id: "cv1", other: null, canSend: false });
  });

  it("the rail is empty, not an error, when the servers cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(prisma.member.findMany).mockRejectedValue(new Error("db"));
    const response = await CONVERSATIONS(get("/api/chat/conversations"));
    expect((await response.json()).rail).toEqual([]);
  });
});

describe("the old pages and the frame draw from the same loaders", () => {
  const source = (file: string) => readFileSync(join(process.cwd(), "src", file), "utf8");
  it.each([
    ["site/pages/ServerChatPage.tsx", "loadServerPage"],
    ["site/pages/ServerSettingsPage.tsx", "loadServerSettingsPage"],
    ["site/pages/ReportsPage.tsx", "loadReportsPage"],
    ["site/pages/ServersPage.tsx", "loadServersPage"],
    ["site/pages/MessagesPage.tsx", "loadMessagesPage"],
    ["site/SiteFrame.tsx", "loadMe"],
  ])("%s calls %s", (file, loader) => {
    expect(source(file)).toMatch(new RegExp(`await ${loader}\\(`));
    expect(source(file)).not.toMatch(/prisma\./);
  });
  it.each([
    ["app/api/chat/me/route.ts", "loadMe"],
    ["app/api/chat/servers/route.ts", "loadServersPage"],
    ["app/api/chat/servers/[id]/route.ts", "loadServerPage"],
    ["app/api/chat/servers/[id]/settings/route.ts", "loadServerSettingsPage"],
    ["app/api/chat/servers/[id]/reports/route.ts", "loadReportsPage"],
    ["app/api/chat/servers/[id]/channels/[channelId]/route.ts", "loadServerPage"],
    ["app/api/chat/conversations/route.ts", "loadMessagesPage"],
    ["app/api/chat/conversations/[id]/route.ts", "loadMessagesPage"],
  ])("%s calls %s", (file, loader) => {
    expect(source(file)).toMatch(new RegExp(`${loader}\\(`));
  });
});
