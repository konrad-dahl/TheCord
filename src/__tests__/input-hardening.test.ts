// @vitest-environment node
// Input a route cannot store answers 4xx with a JSON body, never 500: a body that is not JSON, a NUL byte and a lone
// surrogate in any text, and a name that shows nothing. Every route that takes a JSON body gets each broken body, over the
// in-memory database of the social routes (fake-social-db.ts) with the real rbac.ts under them. The cleaning itself
// (a name goes through the cleaner a description goes through) is
// checked on what reaches the database.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BROKEN_BODIES, UNSTORABLE_TEXTS, expectRefusal, type TextRoute } from "./hostile-input";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => {
  const find = () => db.users.find((u) => u.id === session.userId) ?? null;
  return { getAcceptedUser: async () => ({ user: find(), refusal: null }), getAuthenticatedUser: async () => find(), getVerifiedUser: async () => ({ user: find(), refusal: null }) };
});

import { POST as CREATE_SERVER } from "@/app/api/servers/route";
import { PATCH as PATCH_SERVER } from "@/app/api/servers/[id]/route";
import { PATCH as CHANGE_ROLE } from "@/app/api/servers/[id]/members/[memberId]/route";
import { POST as BAN } from "@/app/api/servers/[id]/members/[memberId]/ban/route";
import { PUT as TIME_OUT } from "@/app/api/servers/[id]/members/[memberId]/timeout/route";
import { POST as CREATE_CHANNEL } from "@/app/api/servers/[id]/channels/route";
import { PATCH as PATCH_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { POST as ACCEPT_TERMS } from "@/app/api/user/terms/route";
import { POST as PRESENCE } from "@/app/api/presence/route";
import { createServerSchema } from "@/lib/validations/server";
import { cleanPlainText } from "@/lib/validations/plain-text";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const post = (method: string, body: string) => ({ method, headers: { "content-type": "application/json" }, body: body === "" ? undefined : body });
const req = (method: string, body: string, url = "http://localhost/api") => new NextRequest(url, post(method, body));

// Every route that reads a JSON body, one body it accepts, and the field a text goes in
const routes: TextRoute[] = [
  { name: "POST /api/servers", field: "name", valid: { name: "A Server" }, send: (b) => CREATE_SERVER(req("POST", b)) },
  { name: "PATCH /api/servers/[id]", field: "name", valid: { name: "Renamed" }, send: (b) => PATCH_SERVER(req("PATCH", b), ctx({ id: "s1" })) },
  { name: "PATCH /api/servers/[id]/members/[memberId]", field: "role", valid: { role: "MODERATOR" }, send: (b) => CHANGE_ROLE(req("PATCH", b), ctx({ id: "s1", memberId: "member-bob-s1" })) },
  { name: "POST .../members/[memberId]/ban", field: "reason", valid: { reason: "Spam" }, send: (b) => BAN(req("POST", b), ctx({ id: "s1", memberId: "member-bob-s1" })) },
  { name: "PUT .../members/[memberId]/timeout", field: "reason", valid: { durationSeconds: 60, reason: "Calm down" }, send: (b) => TIME_OUT(req("PUT", b), ctx({ id: "s1", memberId: "member-bob-s1" })) },
  { name: "POST .../channels", field: "name", valid: { name: "plans" }, send: (b) => CREATE_CHANNEL(req("POST", b), ctx({ id: "s1" })) },
  { name: "PATCH .../channels/[channelId]", field: "topic", valid: { topic: "Plans" }, send: (b) => PATCH_CHANNEL(req("PATCH", b), ctx({ id: "s1", channelId: "c1" })) },
  { name: "POST /api/user/terms", field: "version", valid: { version: "x", terms: true, age: true }, send: (b) => ACCEPT_TERMS(req("POST", b)) },
  { name: "POST /api/presence", field: "tab", valid: { tab: "abcdef123456", visible: true }, send: (b) => PRESENCE(req("POST", b)) },
];

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  db.addUser("alice", "Alice");
  db.addUser("bob", "Bob");
  db.addServer("s1", "alice");
  db.addChannel("c1", "s1");
  db.join("alice", "s1", "OWNER");
  db.join("bob", "s1", "GUEST");
  session.userId = "alice";
  Object.assign(db.prisma.server, {
    create: vi.fn(async ({ data }: { data: { name: string } }) => ({
      id: "s-new",
      name: data.name,
      inviteCode: "code",
      isRestricted: false,
      owner: { id: "alice", name: "Alice", email: "alice@example.test", avatarId: null },
      members: [],
      channels: [],
      createdAt: new Date(),
    })),
    update: vi.fn(),
    count: vi.fn(async () => 0),
  });
});

describe.each(routes)("$name", (route) => {
  it.each(BROKEN_BODIES)("answers 4xx with a JSON body to %s", async (_label, body) => {
    await expectRefusal(await route.send(body));
  });

  it.each(UNSTORABLE_TEXTS)("answers 4xx with a JSON body to %s", async (_label, text) => {
    await expectRefusal(await route.send(JSON.stringify({ ...route.valid, [route.field]: text })));
  });

  it("answers 4xx to the NUL byte or the lone surrogate hidden inside a nested value or a key", async () => {
    await expectRefusal(await route.send(JSON.stringify({ ...route.valid, extra: { deep: ["a\u0000"] } })));
    await expectRefusal(await route.send(JSON.stringify({ ...route.valid, ["k\ud83d"]: 1 })));
  });
});

describe("a server's name", () => {
  const create = (name: unknown) => CREATE_SERVER(req("POST", JSON.stringify({ name })));
  const patch = (name: unknown) => PATCH_SERVER(req("PATCH", JSON.stringify({ name })), ctx({ id: "s1" }));

  it.each(["", "   ", "\t\n  ", "​​​", "\u0007\u0007\u0007\u0007", "‮‮‮", "ab", " a ", "​ab​", 5, null])(
    "is refused when it is blank, shows fewer than 3 characters or is no text: %j",
    async (name) => {
      await expectRefusal(await create(name));
      await expectRefusal(await patch(name));
      expect(db.prisma.server.create).not.toHaveBeenCalled();
      expect(db.prisma.server.update).not.toHaveBeenCalled();
    },
  );

  it("keeps the sequences of a joined emoji: a family, a flag with its selector, a skin tone", async () => {
    const names = ["\u{1F468}\u200d\u{1F469}\u200d\u{1F467} crew", "\u{1F3F3}\uFE0F\u200d\u{1F308} pride", "\u{1F44D}\u{1F3FD} thumbs", "\u2764\uFE0F\u200d\u{1F525} fire"];
    for (const name of names) {
      vi.mocked(db.prisma.server.create).mockClear();
      expect((await create(`  ${name} `)).status).toBe(201);
      expect(db.prisma.server.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name }) }));
    }
  });

  it("is refused when it is only joiners, and the joiner outside a sequence is still replaced", async () => {
    await expectRefusal(await create("\u200d\u200d\u200d\u200d"));
    await expectRefusal(await patch("\u200d \u200d \u200d"));
    expect(db.prisma.server.create).not.toHaveBeenCalled();
    expect((await create("\u200dMy\u200d\u200dCrew\u200d")).status).toBe(201);
    expect(db.prisma.server.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name: "My Crew" }) }));
  });

  it("is refused above 100 characters, counted after cleaning", async () => {
    expect((await create("a".repeat(101))).status).toBe(400);
    expect((await create(`  ${"a".repeat(100)}​ `)).status).toBe(201);
  });

  it("is stored the way a description is: through the same cleaner", async () => {
    const raw = "  My‮ ​ Crew\u0007\n";
    expect((await create(raw)).status).toBe(201);
    expect(db.prisma.server.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name: cleanPlainText(raw) }) }));
    expect(cleanPlainText(raw)).toBe("My Crew");
    expect(createServerSchema.parse({ name: raw }).name).toBe("My Crew");
  });
});
