// @vitest-environment node
// Making a channel private and choosing who reads it, through the real routes and the real rbac.ts over an in-memory
// database (fake-social-db.ts): who may create, change and delete a channel, what a bad list gets, the rule that a server
// keeps a public channel, and who is told of each change (the bus's filter run for every person of the cast).
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFor, subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  const { vi } = await import("vitest");
  type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const db = createFakeSocialDb();
  const models = db.prisma as unknown as Record<string, Record<string, unknown>>;
  let made = 0;
  // The writes the channel routes make, as the database keeps them: a deleted channel takes its list and messages with it
  models.channel.create = vi.fn(async ({ data }: { data: Row }) => {
    const { members, ...columns } = data;
    const row = { id: `made-${++made}`, topic: null, isPrivate: false, createdAt: new Date(), ...columns };
    db.channels.push(row);
    for (const { memberId } of (members?.create ?? []) as { memberId: string }[]) db.channelMembers.push({ channelId: row.id, memberId });
    return row;
  });
  models.channel.update = vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
    const row = db.channels.find((c) => c.id === where.id)!;
    Object.assign(row, data);
    return row;
  });
  models.channel.aggregate = vi.fn(async ({ where }: { where: { serverId: string } }) => ({
    _max: { position: Math.max(-1, ...db.channels.filter((c) => c.serverId === where.serverId).map((c) => c.position)) },
  }));
  models.channel.delete = vi.fn(async ({ where }: { where: { id: string } }) => {
    const index = db.channels.findIndex((c) => c.id === where.id);
    const [gone] = db.channels.splice(index, 1);
    for (const list of [db.channelMembers, db.messages] as { channelId: string }[][]) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].channelId === where.id) list.splice(i, 1);
    }
    return gone;
  });
  models.attachment = { findMany: vi.fn(async () => []) };
  // The groups of the encryption, as far as the channel route touches them: the open group of a channel, and what closing it does
  const groups: { id: string; serverId: string; channelId: string | null; closedAt: Date | null }[] = [];
  (db as unknown as { groups: typeof groups }).groups = groups;
  models.e2eeGroup = {
    findFirst: vi.fn(async ({ where }: { where: Row }) => groups.find((g) => g.channelId === where.channelId && g.closedAt === null) ?? null),
    findMany: vi.fn(async ({ where }: { where: Row }) => groups.filter((g) => g.serverId === where.serverId && g.closedAt === null)),
    updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
      for (const g of groups.filter((x) => x.id === where.id)) Object.assign(g, data);
      return { count: 1 };
    }),
  };
  models.e2eePendingJoin = { deleteMany: vi.fn(async () => ({ count: 0 })) };
  models.e2eeGroupMember = { findMany: vi.fn(async () => []) };
  models.member.update = vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
    const row = db.members.find((m) => m.id === where.id)!;
    Object.assign(row, data);
    return { ...row, user: db.users.find((u) => u.id === row.userId) };
  });
  return { db, session: { userId: null as string | null } };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));

// The block on private channels while the encryption is on (lib/e2ee-server/private-channels.ts), which a test may lift to reach
// what private groups will need: who is listed, and the rekey the answer asks for.
const block = vi.hoisted(() => ({ lifted: false }));
vi.mock("@/lib/e2ee-server/private-channels", async (original) => {
  const real = await original<typeof import("@/lib/e2ee-server/private-channels")>();
  return { ...real, privateChannelsBlocked: () => !block.lifted && real.privateChannelsBlocked() };
});

import { GET as LIST, POST as CREATE } from "@/app/api/servers/[id]/channels/route";
import { PATCH, DELETE } from "@/app/api/servers/[id]/channels/[channelId]/route";
import { GET as LISTED } from "@/app/api/servers/[id]/channels/[channelId]/members/route";
import { PATCH as CHANGE_ROLE } from "@/app/api/servers/[id]/members/[memberId]/route";
import { cast, PRIVATE, PUBLIC, SERVER, seatTheCast, type Person } from "./private-channels-cast";
import { translateError } from "@/i18n/dictionary";
import { PRIVATE_CHANNELS_UNAVAILABLE } from "@/lib/private-channel-block";

const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const request = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/api", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const everyone = Object.keys(cast) as Person[];
const as = (person: Person) => {
  session.userId = cast[person];
};

let heard: RealtimeEvent[];
let unsubscribe: () => void;

beforeEach(() => {
  db.reset();
  seatTheCast(
    db,
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, { isPrivate: isPrivate(id) });
    },
  );
  heard = [];
  unsubscribe = subscribe(SERVER, (event) => heard.push(event));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

const patch = (channel: string, body: unknown) => PATCH(request("PATCH", body), ctx({ id: SERVER, channelId: channel }));
const listedOn = (channel: string) => db.channelMembers.filter((cm) => cm.channelId === channel).map((cm) => cm.memberId);
const memberOf = (person: Person) => `member-${cast[person]}-${SERVER}`;
/** The members of the server who are sent this event on its stream (the stream is closed to a stranger before the filter is asked). */
const hearers = (event: RealtimeEvent) => everyone.filter((p) => p !== "stranger" && isFor(event, cast[p])).sort();
/** A second public channel, so that the one the test changes is not the last. */
const withSecondPublic = () => db.addChannel("pub2", SERVER);
const ofType = (type: RealtimeEvent["type"]) => heard.filter((e) => e.type === type);

describe("making a channel private", () => {
  it.each(["owner", "moderator"] as const)("is allowed to the %s, who picks who reads it", async (person) => {
    withSecondPublic();
    as(person);
    const res = await patch(PUBLIC, { isPrivate: true, userIds: [cast.member] });
    expect(res.status).toBe(200);
    expect((await res.json()).channel.isPrivate).toBe(true);
    expect(db.channels.find((c) => c.id === PUBLIC)!.isPrivate).toBe(true);
    expect(listedOn(PUBLIC)).toEqual([memberOf("member")]);
  });

  it.each(["member", "outsider", "stranger"] as const)("is refused to a %s, and nothing changes", async (person) => {
    as(person);
    const res = await patch(PRIVATE, { isPrivate: false });
    expect(res.status).toBe(403);
    expect(db.channels.find((c) => c.id === PRIVATE)!.isPrivate).toBe(true);
    expect(listedOn(PRIVATE)).toEqual([memberOf("member")]);
    expect(heard).toEqual([]);
  });

  it("leaves the name, the topic and the order to the owner: a moderator who sends them is refused", async () => {
    as("moderator");
    for (const body of [{ name: "renamed" }, { topic: "a topic" }, { position: 0 }, { isPrivate: true, name: "renamed" }]) {
      expect((await patch(PUBLIC, body)).status).toBe(403);
    }
    expect(db.channels.find((c) => c.id === PUBLIC)!.isPrivate).toBe(false);
  });

  it("refuses a list that names someone who is not in the server, and changes nothing", async () => {
    as("owner");
    const res = await patch(PUBLIC, { isPrivate: true, userIds: [cast.member, cast.stranger] });
    expect(res.status).toBe(400);
    expect(db.channels.find((c) => c.id === PUBLIC)!.isPrivate).toBe(false);
    expect(listedOn(PUBLIC)).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("refuses a list that is not a list of ids", async () => {
    as("owner");
    for (const userIds of ["lina", [1], [""], Array.from({ length: 501 }, (_, i) => `u${i}`)]) {
      expect((await patch(PUBLIC, { isPrivate: true, userIds })).status).toBe(400);
    }
    expect(db.channels.find((c) => c.id === PUBLIC)!.isPrivate).toBe(false);
  });

  it("does not list the owner or a moderator: they read every channel, and a row would outlast a change of role", async () => {
    withSecondPublic();
    as("owner");
    await patch(PUBLIC, { isPrivate: true, userIds: [cast.moderator, cast.owner, cast.member] });
    expect(listedOn(PUBLIC)).toEqual([memberOf("member")]);
  });

  it("makes a private channel with an empty list: only the owner and the moderators read it", async () => {
    withSecondPublic();
    as("owner");
    expect((await patch(PUBLIC, { isPrivate: true })).status).toBe(200);
    expect(listedOn(PUBLIC)).toEqual([]);
    expect(hearers(ofType("channel.updated").at(-1)!)).toEqual(["moderator", "owner"]);
  });
});

describe("the last public channel", () => {
  it("cannot be made private: the guests would be left with nothing to read", async () => {
    as("owner");
    const res = await patch(PUBLIC, { isPrivate: true });
    expect(res.status).toBe(409);
    expect(db.channels.find((c) => c.id === PUBLIC)!.isPrivate).toBe(false);
    expect(heard).toEqual([]);
  });

  it("is refused to a moderator as well", async () => {
    as("moderator");
    expect((await patch(PUBLIC, { isPrivate: true, userIds: [cast.member] })).status).toBe(409);
    expect(listedOn(PUBLIC)).toEqual([]);
  });

  it("can be made private once another public channel exists", async () => {
    withSecondPublic();
    as("owner");
    expect((await patch(PUBLIC, { isPrivate: true })).status).toBe(200);
    // and the other one is then the last
    expect((await patch("pub2", { isPrivate: true })).status).toBe(409);
  });

  it("does not stop a channel that is already private from keeping or changing its list", async () => {
    as("owner");
    expect((await patch(PRIVATE, { userIds: [cast.member, cast.outsider] })).status).toBe(200);
    expect(listedOn(PRIVATE).sort()).toEqual([memberOf("member"), memberOf("outsider")].sort());
  });
});

describe("choosing who reads a private channel", () => {
  it("replaces the list with the one sent, and keeps it when only the flag is sent", async () => {
    as("moderator");
    await patch(PRIVATE, { userIds: [cast.outsider] });
    expect(listedOn(PRIVATE)).toEqual([memberOf("outsider")]);
    await patch(PRIVATE, { isPrivate: true });
    expect(listedOn(PRIVATE)).toEqual([memberOf("outsider")]);
  });

  it("keeps the list when the channel is made public, and the same people read it when it is made private again", async () => {
    db.addChannel("pub2", SERVER);
    as("owner");
    expect((await patch(PRIVATE, { isPrivate: false })).status).toBe(200);
    expect(db.channels.find((c) => c.id === PRIVATE)!.isPrivate).toBe(false);
    expect(listedOn(PRIVATE)).toEqual([memberOf("member")]);
    expect((await patch(PRIVATE, { isPrivate: true })).status).toBe(200);
    expect(db.channels.find((c) => c.id === PRIVATE)!.isPrivate).toBe(true);
    expect(listedOn(PRIVATE)).toEqual([memberOf("member")]);
  });

  it("tells the owner and the moderators who is on the list, and no one else", async () => {
    for (const person of ["owner", "moderator"] as const) {
      as(person);
      const res = await LISTED(request("GET"), ctx({ id: SERVER, channelId: PRIVATE }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ isPrivate: true, userIds: [cast.member] });
    }
    for (const person of ["member", "outsider", "stranger"] as const) {
      as(person);
      const res = await LISTED(request("GET"), ctx({ id: SERVER, channelId: PRIVATE }));
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toContain(cast.member);
    }
  });

  it("answers an empty list for a public channel, and 404 for a channel that is not there", async () => {
    as("owner");
    expect(await (await LISTED(request("GET"), ctx({ id: SERVER, channelId: PUBLIC }))).json()).toEqual({ isPrivate: false, userIds: [] });
    expect((await LISTED(request("GET"), ctx({ id: SERVER, channelId: "nope" }))).status).toBe(404);
  });

  it("gives a guest the same refusal for a private channel as for one that is not there", async () => {
    as("outsider");
    const closed = await patch(PRIVATE, { isPrivate: false });
    const missing = await patch("nope", { isPrivate: false });
    expect(closed.status).toBe(missing.status);
    expect(await closed.json()).toEqual(await missing.json());
  });
});

describe("who is told when the access to a channel changes", () => {
  it("sends a person taken off the list channel.deleted, and the people who still read it channel.updated", async () => {
    as("owner");
    await patch(PRIVATE, { userIds: [cast.outsider] });
    // lina comes off, otto comes on
    const deleted = ofType("channel.deleted");
    expect(deleted).toHaveLength(1);
    expect(hearers(deleted[0])).toEqual(["member"]);
    const updated = ofType("channel.updated");
    expect(updated.length).toBeGreaterThan(0);
    expect(hearers(updated.at(-1)!)).toEqual(["moderator", "outsider", "owner"]);
  });

  it("sends everyone who read a channel that was made private, bar the new list, channel.deleted", async () => {
    db.addChannel("pub2", SERVER);
    as("owner");
    await patch(PUBLIC, { isPrivate: true, userIds: [cast.member] });
    const deleted = ofType("channel.deleted");
    expect(deleted).toHaveLength(1);
    expect(hearers(deleted[0])).toEqual(["outsider"]);
    expect(hearers(ofType("channel.updated").at(-1)!)).toEqual(["member", "moderator", "owner"]);
  });

  it("sends a channel made public again to the whole server", async () => {
    as("owner");
    await patch(PRIVATE, { isPrivate: false });
    expect(hearers(ofType("channel.updated").at(-1)!)).toEqual(["member", "moderator", "outsider", "owner"]);
    expect(ofType("channel.deleted")).toEqual([]);
  });

  it("keeps a rename of a private channel to its readers", async () => {
    as("owner");
    await patch(PRIVATE, { name: "the inner circle" });
    expect(hearers(ofType("channel.updated").at(-1)!)).toEqual(["member", "moderator", "owner"]);
  });

  it("puts a private channel into the list of a guest made moderator, and takes it out when they are made a guest again", async () => {
    as("owner");
    const toModerator = await CHANGE_ROLE(request("PATCH", { role: "MODERATOR" }), ctx({ id: SERVER, memberId: memberOf("outsider") }));
    expect(toModerator.status).toBe(200);
    const gained = ofType("channel.updated").at(-1)!;
    expect(hearers(gained)).toEqual(["outsider"]);

    heard.length = 0;
    await CHANGE_ROLE(request("PATCH", { role: "GUEST" }), ctx({ id: SERVER, memberId: memberOf("outsider") }));
    expect(hearers(ofType("channel.deleted").at(-1)!)).toEqual(["outsider"]);
    expect(ofType("channel.updated")).toEqual([]);
  });

  it("says nothing of a private channel a guest is listed on when their role changes between guest and guest", async () => {
    as("owner");
    await CHANGE_ROLE(request("PATCH", { role: "MODERATOR" }), ctx({ id: SERVER, memberId: memberOf("member") }));
    heard.length = 0;
    await CHANGE_ROLE(request("PATCH", { role: "GUEST" }), ctx({ id: SERVER, memberId: memberOf("member") }));
    // lina is on the list: she reads it as a guest, so the channel never leaves her list
    expect(ofType("channel.deleted")).toEqual([]);
  });
});

describe("creating a channel", () => {
  const create = (body: unknown) => CREATE(request("POST", body), ctx({ id: SERVER }));

  it("makes a private one with its list, for the owner", async () => {
    as("owner");
    const res = await create({ name: "backstage", isPrivate: true, userIds: [cast.member] });
    expect(res.status).toBe(201);
    const { channel } = await res.json();
    expect(channel.isPrivate).toBe(true);
    expect(listedOn(channel.id)).toEqual([memberOf("member")]);
    // The world hears nothing of it but the people who read it
    expect(hearers(ofType("channel.created")[0])).toEqual(["member", "moderator", "owner"]);
  });

  it("makes a public one by default, heard by the whole server", async () => {
    as("owner");
    const res = await create({ name: "open house" });
    expect(res.status).toBe(201);
    expect((await res.json()).channel.isPrivate).toBe(false);
    expect(hearers(ofType("channel.created")[0])).toEqual(["member", "moderator", "outsider", "owner"]);
  });

  it("leaves a list sent with a public channel unused", async () => {
    as("owner");
    const { channel } = await (await create({ name: "open house", userIds: [cast.member] })).json();
    expect(listedOn(channel.id)).toEqual([]);
  });

  it("refuses a list that names someone outside the server, and makes nothing", async () => {
    as("owner");
    const before = db.channels.length;
    expect((await create({ name: "backstage", isPrivate: true, userIds: [cast.stranger] })).status).toBe(400);
    expect(db.channels).toHaveLength(before);
    expect(heard).toEqual([]);
  });

  it("is still the owner's to do: a moderator is refused", async () => {
    as("moderator");
    expect((await create({ name: "backstage", isPrivate: true })).status).toBe(403);
  });
});

describe("deleting a private channel", () => {
  it("tells only the people who read it, and takes its list with it", async () => {
    as("owner");
    const res = await DELETE(request("DELETE"), ctx({ id: SERVER, channelId: PRIVATE }));
    expect(res.status).toBe(200);
    expect(hearers(ofType("channel.deleted")[0])).toEqual(["member", "moderator", "owner"]);
    expect(listedOn(PRIVATE)).toEqual([]);
  });

  it("refuses to delete the server's only public channel while private ones remain, so its guests keep a channel to read", async () => {
    as("owner");
    const res = await DELETE(request("DELETE"), ctx({ id: SERVER, channelId: PUBLIC }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("A server must keep at least one public channel");
    expect(db.channels.some((c) => c.id === PUBLIC)).toBe(true);
    expect(heard).toEqual([]);
  });

  it("deletes a public channel once another public one exists", async () => {
    withSecondPublic();
    as("owner");
    expect((await DELETE(request("DELETE"), ctx({ id: SERVER, channelId: PUBLIC }))).status).toBe(200);
    expect(db.channels.some((c) => c.id === PUBLIC)).toBe(false);
  });

  it("is the owner's alone", async () => {
    for (const person of ["moderator", "member", "outsider"] as const) {
      as(person);
      expect((await DELETE(request("DELETE"), ctx({ id: SERVER, channelId: PRIVATE }))).status).toBe(403);
    }
    expect(db.channels.some((c) => c.id === PRIVATE)).toBe(true);
  });
});

describe("the list of channels, once more, after each change", () => {
  const visible = async (person: Person) => {
    as(person);
    const res = await LIST(request("GET"), ctx({ id: SERVER }));
    return ((await res.json()).channels as { id: string }[]).map((c) => c.id);
  };

  it("follows the list at once, for the person added and the person removed", async () => {
    expect(await visible("outsider")).toEqual([PUBLIC]);
    as("owner");
    await patch(PRIVATE, { userIds: [cast.outsider] });
    expect(await visible("outsider")).toEqual([PUBLIC, PRIVATE]);
    expect(await visible("member")).toEqual([PUBLIC]);
  });
});

describe("who may make a private channel public, and what a change of access leaves behind", () => {
  const audit = () => db.moderation.audit.filter((entry) => entry.action === "CHANNEL_ACCESS");

  it("is the owner's alone: a moderator who sends isPrivate false is refused, and nothing changes or is written", async () => {
    withSecondPublic();
    as("moderator");
    const res = await patch(PRIVATE, { isPrivate: false });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/owner/i);
    expect(db.channels.find((c) => c.id === PRIVATE)!.isPrivate).toBe(true);
    expect(audit()).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("still lets a moderator make a channel private and change who reads it, and says so in the log", async () => {
    withSecondPublic();
    as("moderator");
    expect((await patch(PUBLIC, { isPrivate: true, userIds: [cast.member] })).status).toBe(200);
    expect((await patch(PRIVATE, { userIds: [cast.member, cast.outsider] })).status).toBe(200);
    expect(audit().map((e) => [e.actorId, e.reason])).toEqual([
      [cast.moderator, "#pub: made private"],
      [cast.moderator, "#priv: readers changed"],
    ]);
  });

  it("writes one CHANNEL_ACCESS entry when the owner makes it public, and none for a request that changes nothing", async () => {
    withSecondPublic();
    as("owner");
    expect((await patch(PRIVATE, { isPrivate: false })).status).toBe(200);
    expect(audit()).toHaveLength(1);
    expect(audit()[0]).toMatchObject({ serverId: SERVER, action: "CHANNEL_ACCESS", actorId: cast.owner, targetId: null, reason: "#priv: made public" });
    expect((await patch(PRIVATE, { isPrivate: false })).status).toBe(200);
    expect((await patch(PRIVATE, { name: "renamed" })).status).toBe(200);
    expect(audit()).toHaveLength(1);
  });

  it("answers 500 and writes no entry when the entry cannot be written (the real transaction rolls the change back with it)", async () => {
    withSecondPublic();
    as("owner");
    const create = vi.spyOn(db.prisma.auditEntry, "create").mockRejectedValueOnce(new Error("disk full"));
    expect((await patch(PRIVATE, { isPrivate: false })).status).toBe(500);
    create.mockRestore();
  });

  describe("with the encryption on", () => {
    beforeEach(() => {
      vi.stubEnv("E2EE_ENABLED", "true");
    });
    afterEach(() => {
      block.lifted = false;
      vi.unstubAllEnvs();
    });

    it.each(["owner", "moderator"] as const)("refuses the %s who would make a public channel private, and changes nothing", async (person) => {
      withSecondPublic();
      as(person);
      const res = await patch(PUBLIC, { isPrivate: true, userIds: [cast.member] });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: PRIVATE_CHANNELS_UNAVAILABLE });
      expect(db.channels.find((c) => c.id === PUBLIC)!.isPrivate).toBeFalsy();
      expect(listedOn(PUBLIC)).toEqual([]);
      expect(audit()).toEqual([]);
      expect(heard).toEqual([]);
    });

    it("refuses the whole request that would also rename the channel", async () => {
      withSecondPublic();
      as("owner");
      const before = db.channels.find((c) => c.id === PUBLIC)!.name;
      expect((await patch(PUBLIC, { isPrivate: true, name: "renamed" })).status).toBe(409);
      expect(db.channels.find((c) => c.id === PUBLIC)!.name).toBe(before);
    });

    it("refuses to create a private channel, and makes none; a public one is made as before", async () => {
      as("owner");
      const create = (body: unknown) => CREATE(request("POST", body), ctx({ id: SERVER }));
      const before = db.channels.length;
      const res = await create({ name: "backstage", isPrivate: true, userIds: [cast.member] });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: PRIVATE_CHANNELS_UNAVAILABLE });
      expect(db.channels).toHaveLength(before);
      expect(heard).toEqual([]);
      expect((await create({ name: "lobby" })).status).toBe(201);
    });

    it("says why in Swedish too", () => {
      expect(translateError("en", PRIVATE_CHANNELS_UNAVAILABLE)).toBe(PRIVATE_CHANNELS_UNAVAILABLE);
      expect(translateError("sv", PRIVATE_CHANNELS_UNAVAILABLE)).toBe("Privata kanaler finns inte än på en krypterad server");
    });

    it("lists the person who makes a channel private, so its group has someone to make it, and tells the client to make one", async () => {
      block.lifted = true;
      withSecondPublic();
      as("moderator");
      const res = await patch(PUBLIC, { isPrivate: true, userIds: [cast.member] });
      expect(res.status).toBe(200);
      expect((await res.json()).rekey).toBe("create");
      expect(listedOn(PUBLIC).sort()).toEqual([memberOf("member"), memberOf("moderator")].sort());
    });

    it("lists the owner too when the owner makes it private, and keeps a list the request did not send", async () => {
      block.lifted = true;
      withSecondPublic();
      db.listOn(PUBLIC, cast.outsider);
      as("owner");
      expect((await patch(PUBLIC, { isPrivate: true })).status).toBe(200);
      expect(listedOn(PUBLIC).sort()).toEqual([memberOf("outsider"), memberOf("owner")].sort());
    });

    it("closes the group of the channel when the owner makes it public: the channel has no group, the closed one takes nothing", async () => {
      withSecondPublic();
      (db as unknown as { groups: { id: string; serverId: string; channelId: string | null; closedAt: Date | null }[] }).groups.push({ id: "g-priv", serverId: SERVER, channelId: PRIVATE, closedAt: null });
      as("owner");
      const res = await patch(PRIVATE, { isPrivate: false });
      expect(res.status).toBe(200);
      expect((await res.json()).rekey).toBe("close");
      const group = (db as unknown as { groups: { id: string; channelId: string | null; closedAt: Date | null }[] }).groups[0];
      expect(group.channelId).toBeNull();
      expect(group.closedAt).toBeInstanceOf(Date);
    });

    it("says nothing of a rekey when the access did not change between private and public", async () => {
      as("owner");
      const res = await patch(PRIVATE, { userIds: [cast.member, cast.outsider] });
      expect((await res.json()).rekey).toBeUndefined();
    });

    it("lists the owner and a moderator on a list as asked: no role reads it by role, so the list is what lets them in", async () => {
      as("owner");
      expect((await patch(PRIVATE, { userIds: [cast.member, cast.moderator] })).status).toBe(200);
      expect(listedOn(PRIVATE).sort()).toEqual([memberOf("member"), memberOf("moderator")].sort());
    });
  });
});
