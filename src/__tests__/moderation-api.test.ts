// @vitest-environment node
// Moderation through the real routes over an in-memory database (fake-social-db.ts), with the real rbac.ts under them:
// the ladder (nobody acts on an equal or a higher role) for a kick, a ban, a time-out and the removal of a message, what
// each action writes (the ban, the time-out, the audit entry exactly once), what the post routes answer to someone who is
// timed out and when that stops, and that a ban or a kick ends the person's live stream at once.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

import { DELETE as KICK } from "@/app/api/servers/[id]/members/[memberId]/route";
import { POST as BAN } from "@/app/api/servers/[id]/members/[memberId]/ban/route";
import { PUT as TIME_OUT, DELETE as LIFT_TIMEOUT } from "@/app/api/servers/[id]/members/[memberId]/timeout/route";
import { DELETE as UNBAN } from "@/app/api/servers/[id]/bans/[userId]/route";
import { GET as LIST, POST as SEND } from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import { PATCH as EDIT, DELETE as REMOVE } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import { POST as REACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import { DELETE as UNREACT } from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/[emoji]/route";
import { POST as TYPING } from "@/app/api/servers/[id]/channels/[channelId]/typing/route";
import { POST as UPLOAD } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";
import { GET as STREAM } from "@/app/api/servers/[id]/stream/route";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const as = (userId: string | null) => {
  session.userId = userId;
};
const json = (method: string, payload?: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
});
const call = (url = "http://localhost/api") => url;

// alice owns s1; carla and erin are moderators there; bob and dmitri are guests
const member = (userId: string, serverId = "s1") => `member-${userId}-${serverId}`;

let events: RealtimeEvent[] = [];
let stop: () => void = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"], ["carla", "Carla"], ["dmitri", "Dmitri"], ["erin", "Erin"]] as const) db.addUser(id, name);
  db.addServer("s1", "alice");
  db.addServer("s2", "alice");
  db.addChannel("c1", "s1");
  db.addChannel("c3", "s2");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("erin", "s1", "MODERATOR");
  db.join("bob", "s1", "GUEST");
  db.join("dmitri", "s1", "GUEST");
  db.join("alice", "s2", "OWNER");
  db.join("bob", "s2", "GUEST");
  events = [];
  stop();
  stop = subscribe("s1", (event) => events.push(event));
  as(null);
});

afterEach(() => {
  vi.useRealTimers();
  stop();
});

const memberExists = (userId: string) => db.members.some((m) => m.userId === userId && m.serverId === "s1");

async function kick(actor: string, target: string, payload?: unknown) {
  as(actor);
  const res = await KICK(new NextRequest(call(), json("DELETE", payload)), ctx({ id: "s1", memberId: member(target) }));
  return { status: res.status, body: await res.json() };
}
async function ban(actor: string, target: string, payload?: unknown) {
  as(actor);
  const res = await BAN(new NextRequest(call(), json("POST", payload)), ctx({ id: "s1", memberId: member(target) }));
  return { status: res.status, body: await res.json() };
}
async function timeOut(actor: string, target: string, payload?: unknown) {
  as(actor);
  const res = await TIME_OUT(new NextRequest(call(), json("PUT", payload)), ctx({ id: "s1", memberId: member(target) }));
  return { status: res.status, body: await res.json() };
}
async function lift(actor: string, target: string, payload?: unknown) {
  as(actor);
  const res = await LIFT_TIMEOUT(new NextRequest(call(), json("DELETE", payload)), ctx({ id: "s1", memberId: member(target) }));
  return { status: res.status, body: await res.json() };
}
async function unban(actor: string, target: string, payload?: unknown) {
  as(actor);
  const res = await UNBAN(new NextRequest(call(), json("DELETE", payload)), ctx({ id: "s1", userId: target }));
  return { status: res.status, body: await res.json() };
}

const REASON = "Spamming the invite link";
const noWrites = () => {
  expect(db.moderation.bans).toEqual([]);
  expect(db.moderation.timeouts).toEqual([]);
  expect(db.moderation.audit).toEqual([]);
};

describe("the permission ladder: nobody acts on an equal or a higher role", () => {
  // [actor, target, allowed] over the roles: owner alice, moderators carla and erin, guests bob and dmitri
  const pairs: [string, string, boolean][] = [
    ["alice", "carla", true],
    ["alice", "bob", true],
    ["carla", "bob", true],
    ["carla", "erin", false], // an equal role
    ["carla", "alice", false], // a higher role
    ["bob", "dmitri", false], // an equal role
    ["bob", "carla", false],
    ["bob", "alice", false],
    ["alice", "alice", false], // oneself
    ["carla", "carla", false],
  ];

  describe.each([
    ["a kick", (actor: string, target: string) => kick(actor, target)],
    ["a ban", (actor: string, target: string) => ban(actor, target, { reason: REASON })],
    ["a time-out", (actor: string, target: string) => timeOut(actor, target, { durationSeconds: 3600, reason: REASON })],
  ])("%s", (_name, act) => {
    // A kick on oneself is not a kick: DELETE on one's own member row is leaving (see membership-leave.test.ts)
    it.each(pairs.filter(([actor, target]) => _name !== "a kick" || actor !== target))("%s on %s: allowed is %s", async (actor, target, allowed) => {
      const res = await act(actor, target);
      expect(res.status).toBe(allowed ? 200 : 403);
      if (!allowed) {
        // A refusal changes nothing and leaves no entry
        noWrites();
        expect(memberExists(target)).toBe(true);
        expect(events).toEqual([]);
      } else {
        expect(db.moderation.audit).toHaveLength(1);
      }
    });
  });

  it("refuses a member of another server: the ladder reads the target's own server", async () => {
    as("alice");
    const res = await BAN(new NextRequest(call(), json("POST", { reason: REASON })), ctx({ id: "s1", memberId: member("bob", "s2") }));
    expect(res.status).toBe(403);
    expect(db.members.some((m) => m.id === member("bob", "s2"))).toBe(true);
    noWrites();
  });

  it("refuses a person who is not a member, and one who is not signed in", async () => {
    db.addUser("zed", "Zed");
    expect((await ban("zed", "bob", { reason: REASON })).status).toBe(403);
    as(null);
    const res = await BAN(new NextRequest(call(), json("POST", { reason: REASON })), ctx({ id: "s1", memberId: member("bob") }));
    expect(res.status).toBe(401);
    noWrites();
  });
});

describe("a kick", () => {
  it("removes the member, writes one audit entry and tells the server", async () => {
    const res = await kick("carla", "bob");
    expect(res.status).toBe(200);
    expect(memberExists("bob")).toBe(false);
    expect(db.moderation.audit).toEqual([
      expect.objectContaining({ serverId: "s1", action: "KICK", actorId: "carla", targetId: "bob", reason: null, durationSeconds: null }),
    ]);
    expect(events).toEqual([{ type: "member.removed", userId: "bob", memberId: member("bob") }]);
  });

  it("takes the reason it is given", async () => {
    await kick("alice", "carla", { reason: "  Inactive moderator  " });
    expect(db.moderation.audit[0]).toMatchObject({ action: "KICK", reason: "Inactive moderator" });
  });

  it("leaves no ban behind: the invite link still admits the person", async () => {
    await kick("alice", "bob");
    expect(db.moderation.bans).toEqual([]);
  });

  it("refuses a reason over 300 characters and changes nothing", async () => {
    const res = await kick("alice", "bob", { reason: "x".repeat(301) });
    expect(res.status).toBe(400);
    expect(memberExists("bob")).toBe(true);
    noWrites();
  });

  it("writes no entry for a member who is already gone", async () => {
    await kick("alice", "bob");
    const again = await kick("alice", "bob");
    expect(again.status).toBe(403);
    expect(db.moderation.audit).toHaveLength(1);
  });
});

describe("a ban", () => {
  it("removes the member, keeps the ban with its reason and the role, writes one audit entry and tells the server", async () => {
    const res = await ban("carla", "bob", { reason: `  ${REASON}  ` });
    expect(res.status).toBe(200);
    expect(res.body.ban).toMatchObject({ userId: "bob", reason: REASON });

    expect(memberExists("bob")).toBe(false);
    expect(db.moderation.bans).toEqual([expect.objectContaining({ serverId: "s1", userId: "bob", role: "GUEST", reason: REASON, bannedById: "carla" })]);
    expect(db.moderation.audit).toEqual([
      expect.objectContaining({ serverId: "s1", action: "BAN", actorId: "carla", targetId: "bob", reason: REASON }),
    ]);
    expect(events).toEqual([{ type: "member.removed", userId: "bob", memberId: member("bob") }]);
  });

  it("keeps the role of a moderator the owner bans, so only the owner can lift it", async () => {
    await ban("alice", "carla", { reason: REASON });
    expect(db.moderation.bans[0]).toMatchObject({ userId: "carla", role: "MODERATOR" });
  });

  it("ends a time-out the person was under", async () => {
    await timeOut("alice", "bob", { durationSeconds: 3600, reason: "Cool off" });
    expect(db.moderation.timeouts).toHaveLength(1);
    await ban("alice", "bob", { reason: REASON });
    expect(db.moderation.timeouts).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["no reason", {}],
    ["an empty reason", { reason: "" }],
    ["a reason of spaces", { reason: "   " }],
    ["a reason that is not text", { reason: 5 }],
    ["a reason over 300 characters", { reason: "x".repeat(301) }],
  ])("refuses %s, and the member stays", async (_name, payload) => {
    const res = await ban("alice", "bob", payload);
    expect(res.status).toBe(400);
    expect(memberExists("bob")).toBe(true);
    noWrites();
    expect(events).toEqual([]);
  });

  it("answers in the words the Swedish interface translates", async () => {
    const { translateError } = await import("@/i18n/dictionary");
    const res = await ban("alice", "bob", {});
    expect(res.body.error).toBe("A reason is required");
    expect(translateError("sv", res.body.error)).toBe("En orsak krävs");
  });

  it("takes a reason of exactly 300 characters", async () => {
    expect((await ban("alice", "bob", { reason: "x".repeat(300) })).status).toBe(200);
  });
});

describe("the ban list and lifting a ban", () => {
  it("lets a moderator lift the ban of a guest, once, with one audit entry", async () => {
    await ban("carla", "bob", { reason: REASON });
    const res = await unban("erin", "bob");
    expect(res.status).toBe(200);
    expect(db.moderation.bans).toEqual([]);
    expect(db.moderation.audit.map((e) => e.action)).toEqual(["BAN", "UNBAN"]);
    expect(db.moderation.audit[1]).toMatchObject({ actorId: "erin", targetId: "bob", reason: null });

    const again = await unban("erin", "bob");
    expect(again.status).toBe(404);
    expect(db.moderation.audit).toHaveLength(2);
  });

  it("keeps the ladder: a moderator cannot lift the ban of a moderator, the owner can", async () => {
    await ban("alice", "carla", { reason: REASON });
    expect((await unban("erin", "carla")).status).toBe(403);
    expect(db.moderation.bans).toHaveLength(1);
    expect((await unban("alice", "carla")).status).toBe(200);
    expect(db.moderation.bans).toEqual([]);
  });

  it("is not for a guest or for someone outside the server, and says nothing about who is banned", async () => {
    await ban("alice", "bob", { reason: REASON });
    db.addUser("zed", "Zed");
    expect((await unban("dmitri", "bob")).status).toBe(403);
    expect((await unban("zed", "bob")).status).toBe(403);
    expect(db.moderation.bans).toHaveLength(1);
    expect(db.moderation.audit).toHaveLength(1);
  });

  it("answers 404 for a person who is not banned", async () => {
    expect((await unban("alice", "dmitri")).status).toBe(404);
    noWrites();
  });
});

describe("a time-out", () => {
  it("is kept with its end and its reason, writes one audit entry with the length, and tells the person only", async () => {
    const before = Date.now();
    const res = await timeOut("carla", "bob", { durationSeconds: 3600, reason: REASON });
    expect(res.status).toBe(200);

    const row = db.moderation.timeouts[0];
    expect(row).toMatchObject({ serverId: "s1", userId: "bob", reason: REASON, issuedById: "carla" });
    expect((row.until as Date).getTime()).toBeGreaterThanOrEqual(before + 3600_000);
    expect((row.until as Date).getTime()).toBeLessThanOrEqual(Date.now() + 3600_000);
    expect(res.body.timeout).toEqual({ userId: "bob", until: (row.until as Date).toISOString(), reason: REASON });

    expect(db.moderation.audit).toEqual([
      expect.objectContaining({ action: "TIMEOUT", actorId: "carla", targetId: "bob", reason: REASON, durationSeconds: 3600 }),
    ]);
    expect(memberExists("bob")).toBe(true);

    // The event names the person, and the stream hands it to that person's connections alone (see the stream tests below)
    expect(events).toEqual([{ type: "member.timedout", userId: "bob", until: (row.until as Date).toISOString(), reason: REASON }]);
  });

  it("is replaced by a new one: one row, and one entry for each action", async () => {
    await timeOut("carla", "bob", { durationSeconds: 60, reason: "First" });
    await timeOut("alice", "bob", { durationSeconds: 86400, reason: "Second" });
    expect(db.moderation.timeouts).toHaveLength(1);
    expect(db.moderation.timeouts[0]).toMatchObject({ reason: "Second", issuedById: "alice" });
    expect(db.moderation.audit.map((e) => [e.action, e.durationSeconds])).toEqual([["TIMEOUT", 60], ["TIMEOUT", 86400]]);
  });

  it.each([
    ["a minute", 60, 200],
    ["a week", 604800, 200],
    ["less than a minute", 59, 400],
    ["more than a week", 604801, 400],
    ["no length", undefined, 400],
    ["a length that is text", "3600", 400],
    ["a length that is not whole", 90.5, 400],
  ])("takes %s: %s", async (_name, durationSeconds, status) => {
    const res = await timeOut("alice", "bob", { durationSeconds, reason: REASON });
    expect(res.status).toBe(status);
    if (status === 400) noWrites();
  });

  it("needs a reason", async () => {
    for (const reason of [undefined, "", "   "]) {
      expect((await timeOut("alice", "bob", { durationSeconds: 60, reason })).status).toBe(400);
    }
    noWrites();
  });

  it("is lifted by a moderator before its time, with one audit entry", async () => {
    await timeOut("carla", "bob", { durationSeconds: 3600, reason: REASON });
    events.length = 0;
    const res = await lift("erin", "bob", { reason: "Apologised" });
    expect(res.status).toBe(200);
    expect(db.moderation.timeouts).toEqual([]);
    expect(db.moderation.audit.map((e) => e.action)).toEqual(["TIMEOUT", "TIMEOUT_LIFTED"]);
    expect(db.moderation.audit[1]).toMatchObject({ actorId: "erin", targetId: "bob", reason: "Apologised" });
    expect(events).toEqual([{ type: "member.timedout", userId: "bob", until: null, reason: null }]);
  });

  it("cannot be lifted when there is none, or when it has run out", async () => {
    expect((await lift("alice", "bob")).status).toBe(404);
    db.moderation.timeouts.push({ id: "t", serverId: "s1", userId: "bob", until: new Date(Date.now() - 1000), reason: "Old", issuedById: "alice" });
    expect((await lift("alice", "bob")).status).toBe(404);
    expect(db.moderation.audit).toEqual([]);
  });

  it("is lifted by the ladder too: a moderator cannot lift the owner's choice on a moderator", async () => {
    await timeOut("alice", "carla", { durationSeconds: 3600, reason: REASON });
    expect((await lift("erin", "carla")).status).toBe(403);
    expect(db.moderation.timeouts).toHaveLength(1);
  });
});

describe("a timed-out member reads and cannot post", () => {
  const seedTimeout = (until: Date, userId = "bob", serverId = "s1") =>
    db.moderation.timeouts.push({ id: `t-${userId}-${serverId}`, serverId, userId, until, reason: "Cool off", issuedById: "alice" });
  const inAnHour = () => new Date(Date.now() + 3600_000);

  const send = async (userId: string, content = "Hello", extra: Record<string, unknown> = {}, serverId = "s1", channelId = "c1") => {
    as(userId);
    const res = await SEND(
      new NextRequest(call(), json("POST", { clientId: crypto.randomUUID(), content, sentAt: new Date().toISOString(), sequence: 1, ...extra })),
      ctx({ id: serverId, channelId }),
    );
    return { status: res.status, body: await res.json() };
  };

  it("is refused a message with 403, the reason and when it ends, and nothing is stored", async () => {
    const until = inAnHour();
    seedTimeout(until);
    const res = await send("bob");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "timed_out", until: until.toISOString(), reason: "Cool off" });
    expect(db.messages).toEqual([]);
    expect(events).toEqual([]);
  });

  it("is refused a reply, a reaction, a file for the composer, the typing signal and an edit", async () => {
    const original = db.post("c1", "dmitri", "First!");
    const own = db.post("c1", "bob", "Mine");
    seedTimeout(inAnHour());

    expect((await send("bob", "Answer", { replyToId: original.id })).status).toBe(403);

    as("bob");
    const react = await REACT(new NextRequest(call(), json("POST", { emoji: "👍" })), ctx({ id: "s1", channelId: "c1", messageId: original.id }));
    expect(react.status).toBe(403);
    expect((await react.json()).error).toBe("timed_out");

    const typing = await TYPING(new NextRequest(call(), json("POST")), ctx({ id: "s1", channelId: "c1" }));
    expect(typing.status).toBe(403);

    const upload = await UPLOAD(new NextRequest(call("http://localhost/api?name=a.txt"), { method: "POST", body: "text" }), ctx({ id: "s1", channelId: "c1" }));
    expect(upload.status).toBe(403);
    expect((await upload.json()).error).toBe("timed_out");

    // An edit puts new text in front of the server: it is posting too
    const edit = await EDIT(new NextRequest(call(), json("PATCH", { content: "Changed" })), ctx({ id: "s1", channelId: "c1", messageId: own.id }));
    expect(edit.status).toBe(403);
    expect(own.content).toBe("Mine");
  });

  it("still reads the channel, takes back a reaction and deletes their own message", async () => {
    const mine = db.post("c1", "bob", "Mine");
    db.reactions.push({ id: "r1", messageId: mine.id, userId: "bob", emoji: "👍", createdAt: new Date() });
    seedTimeout(inAnHour());

    as("bob");
    const read = await LIST(new NextRequest(call()), ctx({ id: "s1", channelId: "c1" }));
    expect(read.status).toBe(200);
    expect((await read.json()).messages).toHaveLength(1);

    const takeBack = await UNREACT(new NextRequest(call(), json("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: mine.id, emoji: "👍" }));
    expect(takeBack.status).toBe(200);

    const remove = await REMOVE(new NextRequest(call(), json("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: mine.id }));
    expect(remove.status).toBe(200);
  });

  it("holds only for the person, in that server", async () => {
    seedTimeout(inAnHour());
    expect((await send("dmitri")).status).toBe(201);
    expect((await send("bob", "In the other server", {}, "s2", "c3")).status).toBe(201);
  });

  it("holds when the person leaves and joins again", async () => {
    seedTimeout(inAnHour());
    await kick("alice", "bob");
    db.join("bob", "s1", "GUEST");
    expect((await send("bob")).status).toBe(403);
  });

  it("is over when its time has passed: the post goes through, with no job to remove the row", async () => {
    seedTimeout(new Date(Date.now() - 1000));
    expect((await send("bob")).status).toBe(201);
    // The row stays; nothing expires it but the clock
    expect(db.moderation.timeouts).toHaveLength(1);
  });

  it("is over at the very moment it ends, and not a moment before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T12:00:00.000Z"));
    seedTimeout(new Date("2026-12-14T12:01:00.000Z"));

    expect((await send("bob")).status).toBe(403);

    vi.setSystemTime(new Date("2026-12-14T12:00:59.999Z"));
    expect((await send("bob")).status).toBe(403);

    vi.setSystemTime(new Date("2026-12-14T12:01:00.000Z"));
    expect((await send("bob")).status).toBe(201);
  });

  it("is over at once when a moderator lifts it", async () => {
    await timeOut("carla", "bob", { durationSeconds: 3600, reason: REASON });
    expect((await send("bob")).status).toBe(403);
    await lift("carla", "bob");
    expect((await send("bob")).status).toBe(201);
  });
});

describe("removing a message", () => {
  it("takes no reason and leaves no entry when the author removes their own", async () => {
    const mine = db.post("c1", "bob", "Mine");
    as("bob");
    const res = await REMOVE(new NextRequest(call(), json("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: mine.id }));
    expect(res.status).toBe(200);
    expect(db.messages).toEqual([]);
    expect(db.moderation.audit).toEqual([]);
  });

  it("goes with a reason when a moderator removes a guest's message, and leaves one entry naming the author", async () => {
    const bobs = db.post("c1", "bob", "Rude words");
    as("carla");
    const res = await REMOVE(new NextRequest(call(), json("DELETE", { reason: "  Insults  " })), ctx({ id: "s1", channelId: "c1", messageId: bobs.id }));
    expect(res.status).toBe(200);
    expect(db.messages).toEqual([]);
    expect(db.moderation.audit).toEqual([
      expect.objectContaining({ serverId: "s1", action: "MESSAGE_DELETE", actorId: "carla", targetId: "bob", reason: "Insults" }),
    ]);
    // The entry holds no text of the message
    expect(JSON.stringify(db.moderation.audit)).not.toContain("Rude words");
    expect(events.map((e) => e.type)).toEqual(["message.deleted"]);
  });

  it.each([
    ["no body", undefined],
    ["no reason", {}],
    ["an empty reason", { reason: "  " }],
    ["a reason over 300 characters", { reason: "x".repeat(301) }],
  ])("refuses a moderator's removal with %s, and the message stays", async (_name, payload) => {
    const bobs = db.post("c1", "bob", "Words");
    as("carla");
    const res = await REMOVE(new NextRequest(call(), json("DELETE", payload)), ctx({ id: "s1", channelId: "c1", messageId: bobs.id }));
    expect(res.status).toBe(400);
    expect(db.messages).toHaveLength(1);
    expect(db.moderation.audit).toEqual([]);
    expect(events).toEqual([]);
  });

  it("answers a removal with no body in the words of a missing reason", async () => {
    const bobs = db.post("c1", "bob", "Words");
    as("carla");
    const res = await REMOVE(new NextRequest(call(), json("DELETE")), ctx({ id: "s1", channelId: "c1", messageId: bobs.id }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "A reason is required" });
  });

  it("follows the ladder: an owner removes a moderator's message, a moderator does not", async () => {
    const erins = db.post("c1", "erin", "Moderator words");
    as("carla");
    const refused = await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c1", messageId: erins.id }));
    expect(refused.status).toBe(403);
    expect(db.messages).toHaveLength(1);
    expect(db.moderation.audit).toEqual([]);

    as("alice");
    const removed = await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c1", messageId: erins.id }));
    expect(removed.status).toBe(200);
    expect(db.moderation.audit).toHaveLength(1);
  });

  it("is refused for the owner's message and for a guest removing another guest's", async () => {
    const owners = db.post("c1", "alice", "Owner words");
    const dmitris = db.post("c1", "dmitri", "Guest words");
    for (const [actor, message] of [["carla", owners], ["bob", owners], ["bob", dmitris]] as const) {
      as(actor);
      const res = await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c1", messageId: message.id }));
      expect(res.status).toBe(403);
    }
    expect(db.messages).toHaveLength(2);
    expect(db.moderation.audit).toEqual([]);
  });

  it("lets an owner or a moderator remove what a kicked or banned person left behind, and a guest not", async () => {
    db.post("c1", "bob", "Left behind");
    await ban("alice", "bob", { reason: REASON });
    const orphan = db.messages[0];
    expect(orphan.memberId).toBeNull();

    as("dmitri");
    expect((await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c1", messageId: orphan.id }))).status).toBe(403);

    as("carla");
    const res = await REMOVE(new NextRequest(call(), json("DELETE", { reason: "Spam from a banned account" })), ctx({ id: "s1", channelId: "c1", messageId: orphan.id }));
    expect(res.status).toBe(200);
    // The ban cleared the link to the membership and left the author on the message, so the entry names the banned person
    expect(db.moderation.audit.at(-1)).toMatchObject({ action: "MESSAGE_DELETE", actorId: "carla", targetId: "bob", reason: "Spam from a banned account" });
  });

  it("writes exactly one entry for the action, not one for the replies it marks", async () => {
    const bobs = db.post("c1", "bob", "Original");
    db.post("c1", "dmitri", "Reply", { replyToId: bobs.id });
    as("alice");
    await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c1", messageId: bobs.id }));
    expect(db.moderation.audit).toHaveLength(1);
  });

  it("is not reachable through another channel", async () => {
    db.addChannel("c2", "s1");
    const bobs = db.post("c1", "bob", "Words");
    as("alice");
    const res = await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c2", messageId: bobs.id }));
    expect(res.status).toBe(403);
    expect(db.moderation.audit).toEqual([]);
  });
});

describe("the audit entry is written once per action", () => {
  it("counts one entry for each of a series of actions, whatever their order", async () => {
    await timeOut("carla", "bob", { durationSeconds: 300, reason: REASON });
    await lift("carla", "bob");
    await kick("carla", "dmitri", { reason: "Joined by mistake" });
    await ban("alice", "bob", { reason: REASON });
    await unban("alice", "bob");
    const bobsMessage = db.post("c1", "erin", "Words");
    as("alice");
    await REMOVE(new NextRequest(call(), json("DELETE", { reason: REASON })), ctx({ id: "s1", channelId: "c1", messageId: bobsMessage.id }));

    expect(db.moderation.audit.map((e) => e.action)).toEqual(["TIMEOUT", "TIMEOUT_LIFTED", "KICK", "BAN", "UNBAN", "MESSAGE_DELETE"]);
    // Every entry belongs to the server and names an actor
    for (const entry of db.moderation.audit) expect(entry).toMatchObject({ serverId: "s1", actorId: expect.any(String) });
  });

  it("is not written for a refused or an invalid request", async () => {
    await ban("carla", "erin", { reason: REASON });
    await ban("alice", "bob", {});
    await kick("bob", "dmitri");
    await timeOut("alice", "bob", { durationSeconds: 5, reason: REASON });
    expect(db.moderation.audit).toEqual([]);
  });
});

describe("a ban or a kick closes the person's live stream at once", () => {
  const decoder = new TextDecoder();

  async function open(userId: string) {
    as(userId);
    const abort = new AbortController();
    const response = await STREAM(new NextRequest("http://localhost/api/servers/s1/stream", { signal: abort.signal }), ctx({ id: "s1" }));
    const reader = response.body!.getReader();
    // The first bytes are the connection note; after that only events
    await reader.read();
    const frames: string[] = [];
    let closed = false;
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          closed = true;
          return;
        }
        frames.push(decoder.decode(value));
      }
    })();
    return { abort, frames, isClosed: () => closed };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("ends the stream of the banned person, and only theirs", async () => {
    const bobs = await open("bob");
    const dmitris = await open("dmitri");

    await ban("carla", "bob", { reason: REASON });
    await settle();

    expect(bobs.isClosed()).toBe(true);
    expect(bobs.frames.join("")).toContain("event: member.removed");
    expect(dmitris.isClosed()).toBe(false);
    expect(dmitris.frames.join("")).toContain("event: member.removed");
    dmitris.abort.abort();
  });

  it("ends the stream of a kicked person the same way", async () => {
    const bobs = await open("bob");
    await kick("alice", "bob");
    await settle();
    expect(bobs.isClosed()).toBe(true);
  });

  it("refuses a new stream to a banned person: they are no member", async () => {
    await ban("carla", "bob", { reason: REASON });
    as("bob");
    const response = await STREAM(new NextRequest("http://localhost/api/servers/s1/stream"), ctx({ id: "s1" }));
    expect(response.status).toBe(403);
  });

  it("gives the time-out to the connections of the person it is about, and to nobody else's", async () => {
    const bobs = await open("bob");
    const dmitris = await open("dmitri");

    await timeOut("carla", "bob", { durationSeconds: 600, reason: REASON });
    await settle();

    expect(bobs.frames.join("")).toContain("event: member.timedout");
    expect(bobs.frames.join("")).toContain(REASON);
    expect(bobs.isClosed()).toBe(false);
    expect(dmitris.frames.join("")).not.toContain("member.timedout");
    expect(dmitris.frames.join("")).not.toContain(REASON);
    bobs.abort.abort();
    dmitris.abort.abort();
  });
});
