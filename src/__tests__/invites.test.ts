// @vitest-environment node
// Invites that expire, can be limited in uses and can need approval. The real routes and the real lib/invites.ts and rbac.ts run
// over an in-memory database (fake-invites-db.ts) with the unique indexes and the rollback of a real one; the clock is the test's.
// Each rule has its own test: the lifetime (7 days by default), the use limit (counted on landing, never past the limit, also at
// the same moment), the invalid state for an expired, used-up, replaced or unknown invite, approval and its list, the refusal
// that reads as waiting, a kicked person with approval on, a ban, who may do what, and that no answer repeats the secret.
import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeInvites } = await import("./fake-invites-db");
  return { db: createFakeInvites(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async (headers: Headers) => ({ user: db.state.users.find((u) => u.id === (headers.get("x-test-user") ?? session.userId)) ?? null, refusal: null }),
  isServerMember: async (userId: string, serverId: string) => db.state.members.some((m) => m.userId === userId && m.serverId === serverId),
}));

import { POST as PREVIEW } from "@/app/api/invites/preview/route";
import { POST as JOIN } from "@/app/api/servers/join/route";
import { POST as REPLACE } from "@/app/api/servers/[id]/invite/regenerate/route";
import { GET as LIST } from "@/app/api/servers/[id]/join-requests/route";
import { POST as DECIDE } from "@/app/api/servers/[id]/join-requests/[userId]/route";
import { PUT as APPROVAL } from "@/app/api/servers/[id]/join-approval/route";
import { GET as GET_SERVER } from "@/app/api/servers/[id]/route";
import { DELETE as KICK } from "@/app/api/servers/[id]/members/[memberId]/route";
import { waitingCounts, waitingEvents } from "@/lib/join-waiting";
import { subscribeUser } from "@/lib/realtime/direct";
import { inviteSummary, inviteUsable, pickLiveInvite, DEFAULT_INVITE_EXPIRY, INVITE_EXPIRIES } from "@/lib/invites";

const T0 = new Date("2026-12-15T12:00:00Z");
const DAY = 86_400_000;
const TOKEN = "Yc5JfA8uQeAbCdEfGhIjKlMn";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, payload?: unknown) => ({
  method,
  headers: { "content-type": "application/json", origin: "http://localhost" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
});
const as = (userId: string | null) => {
  session.userId = userId;
};
const url = "http://localhost/api";

async function preview(token: string, userId = "eve") {
  as(userId);
  const res = await PREVIEW(new NextRequest(url, json("POST", { token })));
  return { status: res.status, body: await res.json() };
}
async function join(token: string, userId = "eve") {
  as(userId);
  const res = await JOIN(new NextRequest(url, json("POST", { token })));
  return { status: res.status, body: await res.json() };
}
async function replace(userId: string, payload?: unknown) {
  as(userId);
  const res = await REPLACE(new NextRequest(url, json("POST", payload)), ctx({ id: "s1" }));
  return { status: res.status, body: await res.json() };
}
async function waiting(userId: string) {
  as(userId);
  const res = await LIST(new NextRequest(url), ctx({ id: "s1" }));
  return { status: res.status, body: await res.json() };
}
async function decide(userId: string, target: string, decision: unknown) {
  as(userId);
  const res = await DECIDE(new NextRequest(url, json("POST", { decision })), ctx({ id: "s1", userId: target }));
  return { status: res.status, body: await res.json() };
}
async function approval(userId: string, required: unknown) {
  as(userId);
  const res = await APPROVAL(new NextRequest(url, json("PUT", { required })), ctx({ id: "s1" }));
  return { status: res.status, body: await res.json() };
}
/** What each person's own stream is told while `work` runs. */
async function told(userIds: string[], work: () => Promise<unknown>): Promise<Record<string, unknown[]>> {
  const heard: Record<string, unknown[]> = Object.fromEntries(userIds.map((id) => [id, []]));
  const stops = userIds.map((id) => subscribeUser(id, (event) => heard[id].push(event)));
  await work();
  for (const stop of stops) stop();
  return heard;
}
const isMember = (userId: string, serverId = "s1") => db.state.members.some((m) => m.userId === userId && m.serverId === serverId);
const uses = (token = TOKEN) => db.state.invites.find((i) => i.token === token)!.uses;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["carla", "Carla"], ["bob", "Bob"], ["eve", "Eve"], ["fay", "Fay"], ["gus", "Gus"]] as const) db.addUser(id, name);
  db.addServer("s1");
  db.addServer("s2");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  db.join("bob", "s1", "GUEST");
  db.invite(TOKEN, "s1");
  as(null);
});
afterEach(() => vi.useRealTimers());

describe("the lifetime of a link", () => {
  it("is 7 days when the owner picks nothing, and no more than the four choices they are offered", async () => {
    expect(DEFAULT_INVITE_EXPIRY).toBe("7d");
    expect(INVITE_EXPIRIES).toEqual({ "7d": 7 * 86_400, "1h": 3_600, "1d": 86_400, "30d": 30 * 86_400 });
    const { status, body } = await replace("alice");
    expect(status).toBe(200);
    expect(new Date(body.inviteExpiresAt).getTime()).toBe(T0.getTime() + 7 * DAY);
    expect(body.inviteMaxUses).toBeNull();
    expect(body.inviteUses).toBe(0);
  });

  it.each([["1h", 3_600_000], ["1d", DAY], ["7d", 7 * DAY], ["30d", 30 * DAY]] as const)("is %s when the owner picks it", async (expiresIn, ms) => {
    const { body } = await replace("alice", { expiresIn });
    expect(new Date(body.inviteExpiresAt).getTime()).toBe(T0.getTime() + ms);
  });

  it("stops working when it ends: the invite page shows the invalid state, and joining adds nobody", async () => {
    await join(TOKEN, "fay");
    expect(isMember("fay")).toBe(true);
    vi.setSystemTime(T0.getTime() + 7 * DAY - 1);
    expect((await preview(TOKEN, "eve")).body.state).toBe("ok");
    vi.setSystemTime(T0.getTime() + 7 * DAY);
    expect((await preview(TOKEN, "eve")).body).toEqual({ state: "invalid" });
    expect((await join(TOKEN, "eve")).body).toEqual({ outcome: "invalid" });
    expect(isMember("eve")).toBe(false);
  });

  it("is no longer the link the owner is shown once it has ended", async () => {
    db.state.invites[0].expiresAt = new Date(T0.getTime() + 1000);
    db.state.servers[0].invites = db.state.invites;
    expect(inviteSummary(db.state.invites).inviteCode).toBe(TOKEN);
    vi.setSystemTime(T0.getTime() + 2000);
    expect(inviteSummary(db.state.invites)).toEqual({ inviteCode: null, inviteExpiresAt: null, inviteMaxUses: null, inviteUses: 0 });
  });

  it("is read by one rule: not replaced, not ended, not used up", () => {
    const base = { expiresAt: new Date(T0.getTime() + DAY), maxUses: 2, uses: 1, revokedAt: null };
    expect(inviteUsable(base, T0)).toBe(true);
    expect(inviteUsable({ ...base, uses: 2 }, T0)).toBe(false);
    expect(inviteUsable({ ...base, maxUses: null, uses: 999 }, T0)).toBe(true);
    expect(inviteUsable({ ...base, revokedAt: T0 }, T0)).toBe(false);
    expect(inviteUsable({ ...base, expiresAt: T0 }, T0)).toBe(false);
    const newest = { ...base, createdAt: new Date(T0.getTime() + 5) };
    const older = { ...base, createdAt: T0 };
    expect(pickLiveInvite([older, newest], T0)).toBe(newest);
    expect(pickLiveInvite([{ ...newest, revokedAt: T0 }, older], T0)).toBe(older);
    expect(pickLiveInvite(undefined)).toBeNull();
  });
});

describe("the limit of uses", () => {
  beforeEach(() => {
    db.state.invites[0].maxUses = 2;
  });

  it("admits that many people and then shows the invalid state to the next", async () => {
    expect((await join(TOKEN, "eve")).body.outcome).toBe("joined");
    expect((await join(TOKEN, "fay")).body.outcome).toBe("joined");
    expect(uses()).toBe(2);
    expect((await preview(TOKEN, "gus")).body).toEqual({ state: "invalid" });
    expect((await join(TOKEN, "gus")).body).toEqual({ outcome: "invalid" });
    expect(isMember("gus")).toBe(false);
    expect(uses()).toBe(2);
  });

  it("counts a person who lands and nobody else: not a preview, not a member who opens the link again, not a refusal", async () => {
    await preview(TOKEN, "eve");
    await preview(TOKEN, "eve");
    expect(uses()).toBe(0);
    await join(TOKEN, "bob"); // already a member
    expect(uses()).toBe(0);
    db.ban("fay", "s1");
    await join(TOKEN, "fay");
    expect(uses()).toBe(0);
    await join(TOKEN, "eve");
    await join(TOKEN, "eve"); // a second press of the same person
    expect(uses()).toBe(1);
  });

  it("holds when two people press at the same moment on the last use: one gets in", async () => {
    db.state.invites[0].maxUses = 1;
    const press = (who: string) =>
      JOIN(new NextRequest(url, { ...json("POST", { token: TOKEN }), headers: { ...json("POST").headers, "x-test-user": who } }));
    const answers = await Promise.all([press("eve"), press("fay")]);
    const outcomes = (await Promise.all(answers.map((res) => res.json()))).map((body) => body.outcome).sort();
    expect(outcomes).toEqual(["invalid", "joined"]);
    expect(["eve", "fay"].filter((who) => isMember(who))).toHaveLength(1);
    expect(uses()).toBe(1);
  });

  it("counts only the use that landed when an overlapping press loses the unique index", async () => {
    // The check passes, then the other press commits its membership first: the insert is refused, our transaction, the use with it, is rolled back
    const real = db.prisma.$transaction.getMockImplementation()!;
    db.prisma.member.create.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "5" });
    });
    db.prisma.$transaction.mockImplementationOnce(async (work: never) => {
      try {
        return await real(work);
      } finally {
        db.join("eve", "s1");
      }
    });
    const { body } = await join(TOKEN, "eve");
    expect(body.outcome).toBe("member");
    expect(uses()).toBe(0);
    expect(db.state.members.filter((m) => m.userId === "eve")).toHaveLength(1);
  });

  it("is chosen as a whole number from 1 to 1000, or left out for no limit", async () => {
    for (const bad of [0, -1, 1.5, 1001, "5", true]) expect((await replace("alice", { maxUses: bad })).status).toBe(400);
    expect((await replace("alice", { maxUses: 1000 })).body.inviteMaxUses).toBe(1000);
    expect((await replace("alice", { maxUses: 1 })).body.inviteMaxUses).toBe(1);
    expect((await replace("alice", { maxUses: null })).body.inviteMaxUses).toBeNull();
    expect((await replace("alice", { expiresIn: "1y" })).status).toBe(400);
    expect((await replace("alice", { somethingElse: 1 })).status).toBe(400);
  });
});

describe("replacing the link", () => {
  it("stops the old one at once and writes one audit entry", async () => {
    const { body } = await replace("carla", { expiresIn: "1d", maxUses: 5 });
    expect(body.inviteCode).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(body.inviteCode).not.toBe(TOKEN);
    expect((await join(TOKEN, "eve")).body).toEqual({ outcome: "invalid" });
    expect((await join(body.inviteCode, "eve")).body.outcome).toBe("joined");
    expect(db.state.audit).toEqual([expect.objectContaining({ serverId: "s1", action: "INVITE_REGENERATED", actorId: "carla", targetId: null })]);
  });

  it("is for an owner and a moderator, not for a guest or a stranger", async () => {
    for (const who of ["bob", "eve"]) expect((await replace(who)).status).toBe(403);
    expect(db.state.audit).toHaveLength(0);
    expect(db.state.invites.filter((i) => i.revokedAt)).toHaveLength(0);
  });

  it("is shown, with its end and its uses, to an owner and a moderator and not to a guest", async () => {
    const asked = async (userId: string) => {
      as(userId);
      const server = db.state.servers[0];
      db.prisma.server.findUnique.mockImplementationOnce(async () => ({ ...server, members: [], owner: db.state.users[0], invites: db.state.invites }) as never);
      return (await GET_SERVER(new NextRequest(url), ctx({ id: "s1" }))).json();
    };
    expect(await asked("alice")).toMatchObject({ inviteCode: TOKEN, inviteMaxUses: null, inviteUses: 0 });
    expect(await asked("carla")).toMatchObject({ inviteCode: TOKEN });
    expect(Object.keys(await asked("bob"))).not.toContain("inviteCode");
  });
});

describe("the link that was never made, or does not exist", () => {
  it.each(["nope-nope-nope", "x", "", "a b c d e f g", "../../etc", "é".repeat(10)])("reads as the one invalid state: %j", async (token) => {
    expect((await preview(token)).body).toEqual({ state: "invalid" });
    expect((await join(token)).body).toEqual({ outcome: "invalid" });
  });

  it("answers nothing about why: unknown, ended, used up and replaced are the same answer", async () => {
    db.invite("ended-ended-ended", "s1", { expiresAt: new Date(T0.getTime() - 1) });
    db.invite("usedup-usedup-1", "s1", { maxUses: 1, uses: 1 });
    db.invite("replaced-replaced", "s1", { revokedAt: T0 });
    for (const token of ["ended-ended-ended", "usedup-usedup-1", "replaced-replaced", "unknown-unknown-0"]) {
      expect((await preview(token)).body).toEqual({ state: "invalid" });
    }
  });

  it("needs a signed-in person who has accepted the terms", async () => {
    expect((await preview(TOKEN, "nobody")).status).toBe(401);
    expect((await join(TOKEN, "nobody")).status).toBe(401);
  });
});

describe("what the card says before the button is pressed", () => {
  it("names the server and its members, and writes nothing", async () => {
    const { body } = await preview(TOKEN, "eve");
    expect(body).toEqual({ state: "ok", serverId: "s1", serverName: "Server s1", memberCount: 3, needsApproval: false });
    expect(db.state.members).toHaveLength(3);
    expect(db.state.requests).toHaveLength(0);
  });

  it("sends a person who is in the server straight to it", async () => {
    expect((await preview(TOKEN, "bob")).body).toEqual({ state: "member", serverId: "s1" });
  });

  it("tells a banned person the reason, and a kicked person nothing", async () => {
    db.ban("fay", "s1", "Spamming the invite link");
    expect((await preview(TOKEN, "fay")).body).toEqual({ state: "banned", serverName: "Server s1", reason: "Spamming the invite link" });
    expect((await join(TOKEN, "fay")).body).toEqual({ outcome: "banned", serverName: "Server s1", reason: "Spamming the invite link" });
    expect(isMember("fay")).toBe(false);
  });

  it("refuses only the banned account, in that server, and admits them once the ban is lifted", async () => {
    db.ban("fay", "s2");
    expect((await join(TOKEN, "fay")).body.outcome).toBe("joined");
    db.ban("gus", "s1");
    expect((await join(TOKEN, "gus")).body.outcome).toBe("banned");
    db.state.bans.splice(0, db.state.bans.length);
    expect((await join(TOKEN, "gus")).body.outcome).toBe("joined");
  });

  it("repeats nothing of the secret in any answer", async () => {
    const answers = [await preview(TOKEN, "eve"), await join(TOKEN, "eve"), await preview(TOKEN, "eve"), await replace("alice")];
    for (const answer of answers.slice(0, 3)) expect(JSON.stringify(answer.body)).not.toContain(TOKEN);
  });
});

describe("telling those who can let people in that somebody waits", () => {
  const everyone = ["alice", "carla", "bob", "eve", "fay"];
  beforeEach(() => vi.stubEnv("E2EE_ENABLED", "true"));
  afterEach(() => vi.unstubAllEnvs());

  it("tells the owner and the moderators the number, at each request and each decision, and nobody else", async () => {
    let heard = await told(everyone, () => join(TOKEN, "eve"));
    const event = (n: number) => ({ type: "join.waiting", serverId: "s1", waiting: n });
    expect(heard).toEqual({ alice: [event(1)], carla: [event(1)], bob: [], eve: [], fay: [] });
    heard = await told(everyone, () => join(TOKEN, "fay"));
    expect(heard.alice).toEqual([event(2)]);
    // Asking again adds nobody and tells nobody
    expect((await told(everyone, () => join(TOKEN, "fay"))).alice).toEqual([]);

    heard = await told(everyone, () => decide("carla", "eve", "refuse"));
    expect([heard.alice, heard.carla, heard.eve]).toEqual([[event(1)], [event(1)], []]);
    heard = await told(["alice"], () => decide("alice", "fay", "accept"));
    expect(heard.alice).toEqual([event(0)]);
  });

  it("counts only for the servers where a person may let people in, and says the numbers of now to a stream that opens", async () => {
    await join(TOKEN, "eve");
    db.join("alice", "s2", "GUEST");
    expect(await waitingCounts([{ serverId: "s1", role: "OWNER" }, { serverId: "s2", role: "GUEST" }])).toEqual({ s1: 1 });
    expect(await waitingEvents("alice")).toEqual([{ type: "join.waiting", serverId: "s1", waiting: 1 }]);
    expect(await waitingEvents("bob")).toEqual([]);
    await decide("alice", "eve", "refuse");
    expect(await waitingEvents("carla")).toEqual([{ type: "join.waiting", serverId: "s1", waiting: 0 }]);
  });

  it("answers the person who waits whether their encryption is set up, which a revoked device does not count for", async () => {
    expect((await join(TOKEN, "eve")).body).toMatchObject({ outcome: "pending", encrypted: true, identity: false });
    db.state.devices.push({ id: "d1", userId: "eve", revokedAt: new Date() });
    expect((await preview(TOKEN)).body).toMatchObject({ state: "pending", identity: false });
    db.state.devices.push({ id: "d2", userId: "eve", revokedAt: null });
    expect((await preview(TOKEN)).body).toMatchObject({ state: "pending", encrypted: true, identity: true });
  });

  it("puts the person in the list all the same when nobody can be told", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(db.prisma.joinRequest.count).mockRejectedValueOnce(new Error("busy"));
    expect((await join(TOKEN, "eve")).body.outcome).toBe("pending");
    expect(db.state.requests).toHaveLength(1);
    said.mockRestore();
  });
});

describe("approval", () => {
  beforeEach(() => {
    db.state.servers[0].requireApproval = true;
  });

  it("puts a joiner in the list and not in the server, counts the use, and tells them they wait", async () => {
    const { body } = await join(TOKEN, "eve");
    expect(body).toEqual({ outcome: "pending", serverName: "Server s1" });
    expect(isMember("eve")).toBe(false);
    expect(uses()).toBe(1);
    expect((await preview(TOKEN, "eve")).body).toEqual({ state: "pending", serverName: "Server s1" });
    expect((await join(TOKEN, "eve")).body.outcome).toBe("pending");
    expect(db.state.requests).toHaveLength(1);
    expect(uses()).toBe(1);
  });

  it("says on the card that an owner or a moderator decides", async () => {
    expect((await preview(TOKEN, "eve")).body).toMatchObject({ state: "ok", needsApproval: true });
  });

  it("lists the waiting for owners and moderators, oldest first, in the public shape", async () => {
    await join(TOKEN, "eve");
    vi.setSystemTime(T0.getTime() + 1000);
    await join(TOKEN, "fay");
    for (const who of ["alice", "carla"]) {
      const { status, body } = await waiting(who);
      expect(status).toBe(200);
      expect(body.requireApproval).toBe(true);
      expect(body.requests.map((r: { userId: string }) => r.userId)).toEqual(["eve", "fay"]);
      expect(Object.keys(body.requests[0]).sort()).toEqual(["avatarId", "name", "requestedAt", "userId"]);
      expect(JSON.stringify(body)).not.toContain("@example.test");
    }
  });

  it("lets an owner or a moderator accept: the person is a guest, off the list, and the use is not counted again", async () => {
    await join(TOKEN, "eve");
    await join(TOKEN, "fay");
    expect((await decide("carla", "eve", "accept")).body).toEqual({ status: "accepted" });
    expect((await decide("alice", "fay", "accept")).body).toEqual({ status: "accepted" });
    expect(db.state.members.find((m) => m.userId === "eve")?.role).toBe("GUEST");
    expect(isMember("fay")).toBe(true);
    expect(db.state.requests).toHaveLength(0);
    expect(uses()).toBe(2);
    expect((await preview(TOKEN, "eve")).body.state).toBe("member");
  });

  it("lets them refuse: the person is not let in, is not in the list, and reads exactly as waiting, and cannot ask again", async () => {
    await join(TOKEN, "eve");
    expect((await decide("alice", "eve", "refuse")).body).toEqual({ status: "refused" });
    expect(isMember("eve")).toBe(false);
    expect((await waiting("alice")).body.requests).toEqual([]);
    const again = await join(TOKEN, "eve");
    expect(again.body).toEqual({ outcome: "pending", serverName: "Server s1" });
    expect(db.state.requests).toHaveLength(1);
    expect(db.state.requests[0]).toMatchObject({ status: "REFUSED", decidedById: "alice" });
    expect(uses()).toBe(1);
    // and a refused request cannot be accepted by pressing again
    expect((await decide("alice", "eve", "accept")).status).toBe(404);
  });

  it("gives a kicked person no free rejoin: with approval on they wait like anyone, and are not a member", async () => {
    db.join("eve", "s1");
    as("alice");
    const kicked = await KICK(new NextRequest(url, json("DELETE", {})), ctx({ id: "s1", memberId: "member-eve-s1" }));
    expect(kicked.status).toBe(200);
    expect(isMember("eve")).toBe(false);
    expect((await join(TOKEN, "eve")).body.outcome).toBe("pending");
    expect(isMember("eve")).toBe(false);
    // and a second invite does not change it
    const second = (await replace("alice")).body.inviteCode;
    expect((await join(second, "eve")).body.outcome).toBe("pending");
    expect(isMember("eve")).toBe(false);
  });

  it("still lets a kicked person back in freely when approval is off, as a kick leaves no mark", async () => {
    db.state.servers[0].requireApproval = false;
    db.join("eve", "s1");
    as("alice");
    await KICK(new NextRequest(url, json("DELETE", {})), ctx({ id: "s1", memberId: "member-eve-s1" }));
    expect((await join(TOKEN, "eve")).body.outcome).toBe("joined");
  });

  it("does not accept a person who is banned in the meantime, and the request stays", async () => {
    await join(TOKEN, "eve");
    db.ban("eve", "s1");
    const { status, body } = await decide("alice", "eve", "accept");
    expect(status).toBe(409);
    expect(body.error).toMatch(/banned/);
    expect(isMember("eve")).toBe(false);
    expect(db.state.requests).toHaveLength(1);
  });

  it("is for owners and moderators: a guest and a stranger cannot read the list, decide or turn approval off", async () => {
    await join(TOKEN, "eve");
    for (const who of ["bob", "fay"]) {
      expect((await waiting(who)).status).toBe(403);
      expect((await decide(who, "eve", "accept")).status).toBe(403);
      expect((await approval(who, false)).status).toBe(403);
    }
    expect(isMember("eve")).toBe(false);
    expect(db.state.servers[0].requireApproval).toBe(true);
  });

  it("answers 404 for a person who is not waiting, and 400 for a decision that is neither", async () => {
    expect((await decide("alice", "gus", "accept")).status).toBe(404);
    await join(TOKEN, "eve");
    expect((await decide("alice", "eve", "maybe")).status).toBe(400);
    expect((await decide("alice", "eve", undefined)).status).toBe(400);
    expect(db.state.requests[0].status).toBe("PENDING");
  });

  it("is turned on and off by an owner or a moderator, and changes nobody's membership", async () => {
    db.state.servers[0].requireApproval = false;
    expect((await approval("carla", true)).body).toEqual({ requireApproval: true });
    expect(db.state.servers[0].requireApproval).toBe(true);
    await join(TOKEN, "eve");
    expect((await approval("alice", false)).body).toEqual({ requireApproval: false });
    expect(db.state.requests).toHaveLength(1);
    expect((await join(TOKEN, "fay")).body.outcome).toBe("joined");
    expect((await approval("alice", "yes")).status).toBe(400);
    expect(isMember("bob")).toBe(true);
  });
});
