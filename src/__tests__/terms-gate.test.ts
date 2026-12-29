// @vitest-environment node
// The terms gate on the server. Everything here runs the real routes and the real getAcceptedUser; only the
// session (the Clerk kit), the database and the membership rules are faked. A person is signed in as `person`, a
// plain object that the acceptance route updates the way the database would.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "@/lib/terms";

const session = vi.hoisted(() => ({ person: null as Record<string, unknown> | null }));

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn() }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({
    getAppUser: async () => session.person,
    health: async () => ({ ok: true, mode: "demo" }),
  }),
  deleteClerkUser: vi.fn(),
}));
// The upload routes are outside the proxy and read the session through the kit's Node half
vi.mock("@konrad-dahl/clerk-kit/node", () => ({
  createNodeAuth: () => ({ authenticate: async () => session.person }),
}));
vi.mock("@/lib/rbac", () => ({
  getServerMember: vi.fn(),
  canPost: vi.fn(),
  isServerOwner: vi.fn(),
  canEditServer: vi.fn(),
  canDeleteServer: vi.fn(),
  resolveMemberAction: vi.fn(),
  getMessageRemoval: vi.fn(),
  canCreateChannel: vi.fn(),
  canRenameChannel: vi.fn(),
  canReorderChannels: vi.fn(),
  canDeleteChannel: vi.fn(),
  getReadableAttachment: vi.fn(),
  getVoiceAccess: vi.fn(),
  resolveVoiceAction: vi.fn(),
  canSpeakInCall: vi.fn(),
}));
vi.mock("@/lib/rbac-message-edit", () => ({ canEditMessage: vi.fn() }));
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/prisma", async () => ({
  prisma: {
    ...(await import("./fake-account-records")).createAccountRecords().models,
    user: { update: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
    directMessage: { findMany: vi.fn(async () => []) },
    attachment: { findMany: vi.fn(async () => []) },
    ban: { findMany: vi.fn(async () => []) },
    userBlock: { findMany: vi.fn(async () => []) },
    timeout: { findMany: vi.fn(async () => []) },
    auditEntry: { findMany: vi.fn(async () => []) },
    conversation: { deleteMany: vi.fn() },
    waitlistSignup: { deleteMany: vi.fn() },
    e2eeGroup: { deleteMany: vi.fn() },
    member: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
    voiceParticipant: { findMany: vi.fn(async () => []), findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    server: { findUnique: vi.fn(), findMany: vi.fn(async () => []), create: vi.fn() },
    channel: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), aggregate: vi.fn() },
    message: { findMany: vi.fn(async () => []), findFirst: vi.fn() },
    report: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { POST as ACCEPT } from "@/app/api/user/terms/route";
import { GET as EXPORT } from "@/app/api/user/export/route";
import { DELETE as DELETE_ACCOUNT } from "@/app/api/user/delete/route";
import { GET as HEALTH } from "@/app/api/health/route";
import { POST as CREATE_SERVER } from "@/app/api/servers/route";
import { GET as GET_SERVER, PATCH as PATCH_SERVER, DELETE as DELETE_SERVER } from "@/app/api/servers/[id]/route";
import { GET as LIST_MEMBERS } from "@/app/api/servers/[id]/members/route";
import { PATCH as PATCH_MEMBER, DELETE as KICK_MEMBER } from "@/app/api/servers/[id]/members/[memberId]/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";
import { GET as UNREAD } from "@/app/api/servers/[id]/unread/route";
import { POST as MARK_READ } from "@/app/api/servers/[id]/channels/[channelId]/read/route";
import { GET as LIST_CHANNELS, POST as CREATE_CHANNEL } from "@/app/api/servers/[id]/channels/route";
import { PATCH as PATCH_CHANNEL, DELETE as DELETE_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { GET as LIST_MESSAGES, POST as SEND_MESSAGE } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { POST as ADD_REACTION } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { DELETE as REMOVE_REACTION } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/[emoji]/route";
import { GET as LIST_CONVERSATIONS, POST as OPEN_CONVERSATION } from "@/app/api/conversations/route";
import { GET as DIRECT_UNREAD } from "@/app/api/conversations/unread/route";
import { GET as GET_CONVERSATION } from "@/app/api/conversations/[id]/route";
import { GET as LIST_DIRECT_MESSAGES, POST as SEND_DIRECT_MESSAGE } from "@/app/api/conversations/[id]/messages/route";
import { PATCH as EDIT_DIRECT_MESSAGE, DELETE as DELETE_DIRECT_MESSAGE } from "@/app/api/conversations/[id]/messages/[messageId]/route";
import { POST as READ_CONVERSATION } from "@/app/api/conversations/[id]/read/route";
import { POST as UPLOAD_TO_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";
import { POST as UPLOAD_TO_CONVERSATION } from "@/app/api/conversations/[id]/attachments/route";
import { GET as DOWNLOAD_ATTACHMENT, DELETE as TAKE_BACK_ATTACHMENT } from "@/app/api/attachments/[id]/route";
import { GET as USER_STREAM } from "@/app/api/me/stream/route";
import { GET as LIST_VOICE } from "@/app/api/servers/[id]/voice/route";
import { POST as JOIN_VOICE, DELETE as LEAVE_VOICE, PATCH as VOICE_STATE } from "@/app/api/servers/[id]/channels/[channelId]/voice/route";
import { PATCH as MODERATE_VOICE } from "@/app/api/servers/[id]/members/[memberId]/voice/route";
import {
  PATCH as EDIT_MESSAGE,
  DELETE as DELETE_MESSAGE,
} from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";

const at = new Date("2026-12-14T09:00:00Z");
const signedInAs = (termsVersion: string | null, termsAcceptedAt: Date | null = null) => {
  session.person = {
    id: "u-me",
    clerkId: "mock-me",
    email: "me@example.test",
    name: "Me",
    createdAt: at,
    termsVersion,
    termsAcceptedAt,
  };
};

const request = (method: string, body?: unknown, url = "http://localhost/api") =>
  new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = { id: "s1", channelId: "c1", memberId: "m1", messageId: "msg1", emoji: "👍" };
const ctx = { params: Promise.resolve(params) };

type Handler = (req: NextRequest, context: never) => Promise<Response>;
/** Every route that acts for a signed-in person, as the handler and a request it accepts. */
const gated: [string, Handler, () => NextRequest][] = [
  ["POST /api/servers", CREATE_SERVER as Handler, () => request("POST", { name: "Guild", isRestricted: false })],
  ["GET /api/servers/[id]", GET_SERVER as Handler, () => request("GET")],
  ["PATCH /api/servers/[id]", PATCH_SERVER as Handler, () => request("PATCH", { name: "New name" })],
  ["DELETE /api/servers/[id]", DELETE_SERVER as Handler, () => request("DELETE")],
  ["GET /api/servers/[id]/members", LIST_MEMBERS as Handler, () => request("GET")],
  ["PATCH /api/servers/[id]/members/[memberId]", PATCH_MEMBER as Handler, () => request("PATCH", { role: "MODERATOR" })],
  ["DELETE /api/servers/[id]/members/[memberId]", KICK_MEMBER as Handler, () => request("DELETE")],
  ["GET /api/servers/[id]/stream", STREAM as Handler, () => request("GET")],
  ["GET /api/servers/[id]/unread", UNREAD as Handler, () => request("GET")],
  ["POST /api/servers/[id]/channels/[channelId]/read", MARK_READ as Handler, () => request("POST", { upTo: "msg1" })],
  ["GET /api/servers/[id]/channels", LIST_CHANNELS as Handler, () => request("GET")],
  ["POST /api/servers/[id]/channels", CREATE_CHANNEL as Handler, () => request("POST", { name: "gear" })],
  ["PATCH /api/servers/[id]/channels/[channelId]", PATCH_CHANNEL as Handler, () => request("PATCH", { name: "gear" })],
  ["DELETE /api/servers/[id]/channels/[channelId]", DELETE_CHANNEL as Handler, () => request("DELETE")],
  ["GET /api/servers/[id]/channels/[channelId]/messages", LIST_MESSAGES as Handler, () => request("GET")],
  ["POST /api/servers/[id]/channels/[channelId]/messages", SEND_MESSAGE as Handler, () => request("POST", { content: "hi" })],
  ["PATCH .../messages/[messageId]", EDIT_MESSAGE as Handler, () => request("PATCH", { content: "edited" })],
  ["DELETE .../messages/[messageId]", DELETE_MESSAGE as Handler, () => request("DELETE")],
  ["POST .../messages/[messageId]/reactions", ADD_REACTION as Handler, () => request("POST", { emoji: "👍" })],
  ["DELETE .../messages/[messageId]/reactions/[emoji]", REMOVE_REACTION as Handler, () => request("DELETE")],
  ["GET /api/conversations", LIST_CONVERSATIONS as Handler, () => request("GET")],
  ["POST /api/conversations", OPEN_CONVERSATION as Handler, () => request("POST", { userId: "u-other" })],
  ["GET /api/conversations/unread", DIRECT_UNREAD as Handler, () => request("GET")],
  ["GET /api/conversations/[id]", GET_CONVERSATION as Handler, () => request("GET")],
  ["GET /api/conversations/[id]/messages", LIST_DIRECT_MESSAGES as Handler, () => request("GET")],
  ["POST /api/conversations/[id]/messages", SEND_DIRECT_MESSAGE as Handler, () => request("POST", { content: "hi" })],
  ["PATCH /api/conversations/[id]/messages/[messageId]", EDIT_DIRECT_MESSAGE as Handler, () => request("PATCH", { content: "edited" })],
  ["DELETE /api/conversations/[id]/messages/[messageId]", DELETE_DIRECT_MESSAGE as Handler, () => request("DELETE")],
  ["POST /api/conversations/[id]/read", READ_CONVERSATION as Handler, () => request("POST", { upTo: "msg1" })],
  ["POST /api/servers/[id]/channels/[channelId]/attachments", UPLOAD_TO_CHANNEL as Handler, () => request("POST", undefined, "http://localhost/api?name=a.png")],
  ["POST /api/conversations/[id]/attachments", UPLOAD_TO_CONVERSATION as Handler, () => request("POST", undefined, "http://localhost/api?name=a.png")],
  ["GET /api/attachments/[id]", DOWNLOAD_ATTACHMENT as Handler, () => request("GET")],
  ["DELETE /api/attachments/[id]", TAKE_BACK_ATTACHMENT as Handler, () => request("DELETE")],
  ["GET /api/me/stream", USER_STREAM as Handler, () => request("GET")],
  ["GET /api/servers/[id]/voice", LIST_VOICE as Handler, () => request("GET")],
  ["POST /api/servers/[id]/channels/[channelId]/voice", JOIN_VOICE as Handler, () => request("POST")],
  ["DELETE /api/servers/[id]/channels/[channelId]/voice", LEAVE_VOICE as Handler, () => request("DELETE")],
  ["PATCH /api/servers/[id]/channels/[channelId]/voice", VOICE_STATE as Handler, () => request("PATCH", { muted: true })],
  ["PATCH /api/servers/[id]/members/[memberId]/voice", MODERATE_VOICE as Handler, () => request("PATCH", { muted: true })],
];

beforeEach(() => {
  vi.resetAllMocks();
  session.person = null;
  // The acceptance route writes to the row; the fake database applies it to the signed-in person.
  vi.mocked(prisma.user.update).mockImplementation((async (args: { data: Record<string, unknown> }) => {
    Object.assign(session.person ?? {}, args.data);
    return { termsVersion: args.data.termsVersion, termsAcceptedAt: args.data.termsAcceptedAt };
  }) as never);
});

describe("POST /api/user/terms", () => {
  const accept = (body: unknown) => ACCEPT(request("POST", body));

  it("needs a session", async () => {
    const response = await accept({ version: TERMS_VERSION, terms: true, age: true });
    expect(response.status).toBe(401);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses a call without the terms tick (400)", async () => {
    signedInAs(null);
    const response = await accept({ version: TERMS_VERSION, terms: false, age: true });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/terms/i);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses a call without the age tick (400)", async () => {
    signedInAs(null);
    const response = await accept({ version: TERMS_VERSION, terms: true, age: false });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/13/);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses ticks that are missing, or are not true (400)", async () => {
    signedInAs(null);
    for (const body of [
      { version: TERMS_VERSION },
      { version: TERMS_VERSION, terms: true },
      { version: TERMS_VERSION, age: true },
      { version: TERMS_VERSION, terms: "true", age: "true" },
      { version: TERMS_VERSION, terms: 1, age: 1 },
    ]) {
      expect((await accept(body)).status).toBe(400);
    }
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses a body with no version (400) and a body that is not JSON (400)", async () => {
    signedInAs(null);
    expect((await accept({ terms: true, age: true })).status).toBe(400);
    const notJson = new NextRequest("http://localhost/api/user/terms", { method: "POST", headers: { "content-type": "application/json" }, body: "nope" });
    expect((await ACCEPT(notJson)).status).toBe(400);
  });

  it("refuses a version other than the current one (409)", async () => {
    signedInAs(null);
    const response = await accept({ version: "2026-12-01", terms: true, age: true });
    expect(response.status).toBe(409);
    expect((await response.json()).version).toBe(TERMS_VERSION);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("stores the version and the time on the user row", async () => {
    signedInAs(null);
    const before = Date.now();
    const response = await accept({ version: TERMS_VERSION, terms: true, age: true });
    expect(response.status).toBe(200);
    const call = vi.mocked(prisma.user.update).mock.calls[0][0];
    expect(call.where).toEqual({ id: "u-me" });
    expect(call.data.termsVersion).toBe(TERMS_VERSION);
    const stored = call.data.termsAcceptedAt as Date;
    expect(stored.getTime()).toBeGreaterThanOrEqual(before);
    expect(stored.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await response.json()).termsVersion).toBe(TERMS_VERSION);
  });

  it("takes a person with an older version through, and records the new one", async () => {
    signedInAs("2026-12-01", new Date("2026-12-01T10:00:00Z"));
    const response = await accept({ version: TERMS_VERSION, terms: true, age: true });
    expect(response.status).toBe(200);
    expect(session.person?.termsVersion).toBe(TERMS_VERSION);
  });
});

describe("the gate on the routes that act for a person", () => {
  it.each(gated)("%s answers 403 terms_required to a person who has not accepted", async (_name, handler, make) => {
    signedInAs(null);
    const response = await handler(make(), ctx as never);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "terms_required" });
  });

  it.each(gated)("%s answers 403 terms_required to a person on an older version", async (_name, handler, make) => {
    signedInAs("2026-12-01", new Date("2026-12-01T10:00:00Z"));
    const response = await handler(make(), ctx as never);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "terms_required" });
  });

  it.each(gated)("%s reaches no data and no rule before the gate answers", async (_name, handler, make) => {
    signedInAs(null);
    await handler(make(), ctx as never);
    expect(getServerMember).not.toHaveBeenCalled();
    for (const model of [prisma.server, prisma.channel, prisma.message, prisma.member, prisma.conversation, prisma.directMessage]) {
      for (const fn of Object.values(model)) expect(fn).not.toHaveBeenCalled();
    }
  });

  it.each(gated)("%s keeps its 401 for a visitor with no session", async (_name, handler, make) => {
    const response = await handler(make(), ctx as never);
    expect(response.status).toBe(401);
  });

  it("answers 403 on a gated route, then 200 once the person has accepted", async () => {
    signedInAs(null);
    vi.mocked(getServerMember).mockResolvedValue({ id: "member-me", role: "OWNER" } as never);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([
      { id: "c1", name: "general", position: 0, serverId: "s1", createdAt: at },
    ] as never);

    const before = await LIST_CHANNELS(request("GET"), ctx);
    expect(before.status).toBe(403);
    expect(await before.json()).toEqual({ error: "terms_required" });

    expect((await ACCEPT(request("POST", { version: TERMS_VERSION, terms: true, age: true }))).status).toBe(200);

    const after = await LIST_CHANNELS(request("GET"), ctx);
    expect(after.status).toBe(200);
    expect((await after.json()).channels).toHaveLength(1);
  });

  it("refuses the server stream before the person has accepted, and opens it after", async () => {
    signedInAs(null);
    vi.mocked(getServerMember).mockResolvedValue({ id: "member-me", role: "GUEST" } as never);

    const abort = new AbortController();
    const open = () =>
      STREAM(new NextRequest("http://localhost/api/servers/s1/stream", { signal: abort.signal }), ctx);

    const before = await open();
    expect(before.status).toBe(403);
    expect(await before.json()).toEqual({ error: "terms_required" });
    expect(getServerMember).not.toHaveBeenCalled();

    await ACCEPT(request("POST", { version: TERMS_VERSION, terms: true, age: true }));

    const after = await open();
    expect(after.status).toBe(200);
    expect(after.headers.get("content-type")).toContain("text/event-stream");
    abort.abort();
    await after.body?.cancel();
  });

  it("asks again when the version changes: a person on the old version is refused after the constant moves", async () => {
    signedInAs(TERMS_VERSION, at);
    vi.mocked(getServerMember).mockResolvedValue({ id: "member-me", role: "OWNER" } as never);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([] as never);
    expect((await LIST_CHANNELS(request("GET"), ctx)).status).toBe(200);
    // The same person after a later release: their stored version is no longer the current one.
    signedInAs("2026-11-30", at);
    expect((await LIST_CHANNELS(request("GET"), ctx)).status).toBe(403);
  });
});

describe("the routes the gate leaves open", () => {
  const full = {
    id: "u-me",
    email: "me@example.test",
    name: "Me",
    createdAt: at,
    termsVersion: null as string | null,
    termsAcceptedAt: null as Date | null,
    memberships: [],
    mentions: [],
    reactions: [],
    servers: [],
  };

  it("GET /api/user/export answers 200 to a person who has not accepted, with the two fields", async () => {
    signedInAs(null);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(full as never);
    const response = await EXPORT(request("GET"));
    expect(response.status).toBe(200);
    const { user } = await response.json();
    expect(user).toHaveProperty("termsVersion", null);
    expect(user).toHaveProperty("termsAcceptedAt", null);
  });

  it("GET /api/user/export carries the version and the time after the person has accepted", async () => {
    signedInAs(null);
    await ACCEPT(request("POST", { version: TERMS_VERSION, terms: true, age: true }));
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      ...full,
      termsVersion: session.person?.termsVersion,
      termsAcceptedAt: session.person?.termsAcceptedAt,
    } as never);
    const { user } = await (await EXPORT(request("GET"))).json();
    expect(user.termsVersion).toBe(TERMS_VERSION);
    expect(new Date(user.termsAcceptedAt).getTime()).toBeLessThanOrEqual(Date.now());
    expect(new Date(user.termsAcceptedAt).getTime()).toBeGreaterThan(0);
  });

  it("GET /api/user/export answers 200 to a person on an older version", async () => {
    signedInAs("2026-12-01", new Date("2026-12-01T10:00:00Z"));
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...full, termsVersion: "2026-12-01" } as never);
    const response = await EXPORT(request("GET"));
    expect(response.status).toBe(200);
    expect((await response.json()).user.termsVersion).toBe("2026-12-01");
  });

  it("DELETE /api/user/delete answers 200 to a person who has not accepted", async () => {
    signedInAs(null);
    vi.mocked(prisma.member.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.user.delete).mockResolvedValue({} as never);
    const response = await DELETE_ACCOUNT(request("DELETE"));
    expect(response.status).toBe(200);
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: "u-me" } });
  });

  it("GET /api/health answers 200 with no session at all", async () => {
    expect((await HEALTH()).status).toBe(200);
  });

  it("POST /api/user/terms answers 200 to a person who has not accepted", async () => {
    signedInAs(null);
    expect((await ACCEPT(request("POST", { version: TERMS_VERSION, terms: true, age: true }))).status).toBe(200);
  });
});

describe("no route can forget the gate", () => {
  /** The routes that stay open to a person who has not accepted, and the reason each does. */
  const open: Record<string, string> = {
    "api/health/route.ts": "reads no person",
    "api/waitlist/route.ts": "reads no person: the closed beta's newsletter sign-up is open to anyone",
    "api/user/terms/route.ts": "the way through the gate",
    "api/user/export/route.ts": "the person's data stays theirs to take",
    "api/user/delete/route.ts": "the person's account stays theirs to erase",
    "api/user/data/route.ts": "the person's data stays theirs to erase, with the sign-in kept",
    // The second factor comes before the terms (D-0417): these set it up and check it, so they cannot wait for an acceptance.
    // Each reads the person through getFactorUser, which holds the session to the second factor itself (second-factor-gate.test.ts).
    "api/user/second-factor/verify/route.ts": "gives the proof of the second factor",
    "api/user/second-factor/totp/setup/route.ts": "enrolment of the authenticator app",
    "api/user/second-factor/totp/confirm/route.ts": "enrolment of the authenticator app",
    "api/user/second-factor/totp/disable/route.ts": "management of the second factor",
    "api/user/second-factor/backup-codes/route.ts": "management of the second factor",
    "api/user/second-factor/passkeys/register/options/route.ts": "enrolment of a passkey",
    "api/user/second-factor/passkeys/register/verify/route.ts": "enrolment of a passkey",
    "api/user/second-factor/passkeys/authenticate/options/route.ts": "shows a passkey as the second factor",
    "api/user/second-factor/passkeys/[id]/route.ts": "management of the second factor",
    // The chat client's screens answer a person who has not accepted in the body (kind: "termsNeeded"), with no data of the screen
    // (src/__tests__/chat-page-data.test.ts). Each reads the person through getChatPageUser and checks the gate itself.
    "api/chat/me/route.ts": "tells the client whether the terms are accepted",
    "api/chat/servers/route.ts": "answers kind termsNeeded before any data",
    "api/chat/servers/[id]/route.ts": "answers kind termsNeeded before any data",
    "api/chat/servers/[id]/channels/[channelId]/route.ts": "answers kind termsNeeded before any data",
    "api/chat/servers/[id]/settings/route.ts": "answers kind termsNeeded before any data",
    "api/chat/servers/[id]/reports/route.ts": "answers kind termsNeeded before any data",
    "api/chat/conversations/route.ts": "answers kind termsNeeded before any data",
    "api/chat/conversations/[id]/route.ts": "answers kind termsNeeded before any data",
    "api/voice/webhook/route.ts": "called by the media server, which signs it; no person is behind it",
  };

  const routeFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? routeFiles(path) : name === "route.ts" ? [path] : [];
    });
  const root = join(process.cwd(), "src/app");
  const files = routeFiles(join(root, "api")).map((path) => path.slice(root.length + 1));

  it("finds the routes", () => {
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const name of Object.keys(open)) expect(files).toContain(name);
  });

  it("has every route read its person through getAcceptedUser, except the ones that stay open", () => {
    for (const file of files) {
      const source = readFileSync(join(root, file), "utf8");
      if (file in open) {
        expect(source, `${file} is open (${open[file]}) and must not use getAcceptedUser`).not.toMatch(/getAcceptedUser\(/);
      } else {
        expect(source, `${file} acts for a person and must call getAcceptedUser`).toMatch(/await getAcceptedUser\(/);
        expect(source, `${file} must not read the person around the gate`).not.toMatch(/getAuthenticatedUser\(/);
      }
    }
  });

  it("returns the refusal before anything else in every gated route", () => {
    for (const file of files.filter((f) => !(f in open))) {
      const source = readFileSync(join(root, file), "utf8");
      const gates = source.match(/await getAcceptedUser\(/g)?.length ?? 0;
      const returns = source.match(/if \(refusal\) return refusal;/g)?.length ?? 0;
      expect(returns, file).toBe(gates);
    }
  });
});
