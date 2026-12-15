// @vitest-environment node
// The one rule behind every private channel (src/lib/channel-access.ts), asked over real queries on an in-memory database
// (fake-social-db.ts): who reads a public channel, who reads a private one, and what ends or starts a person's place on it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb() };
});

vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import {
  audienceIds,
  canReadChannel,
  channelAudience,
  filterChannelReaders,
  findReadableChannel,
  listedMemberIds,
  listReadableChannels,
  mayReadChannel,
  readableChannelIds,
  setChannelMembers,
  UnknownMemberError,
} from "@/lib/channel-access";
import { cast, channelId, matrix, PRIVATE, PUBLIC, SERVER, seatTheCast, type Person } from "./private-channels-cast";

beforeEach(() => {
  db.reset();
  seatTheCast(
    db,
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, { isPrivate: isPrivate(id) });
    },
  );
  db.addServer("s2", cast.stranger);
  db.addChannel("elsewhere", "s2");
  db.join(cast.stranger, "s2", "OWNER");
});

describe("mayReadChannel, the rule on its own", () => {
  it("lets everyone read a public channel and the owner, the moderators and the listed read a private one", () => {
    for (const role of ["OWNER", "MODERATOR", "GUEST"] as const) {
      expect(mayReadChannel({ isPrivate: false, role, listed: false })).toBe(true);
    }
    expect(mayReadChannel({ isPrivate: true, role: "OWNER", listed: false })).toBe(true);
    expect(mayReadChannel({ isPrivate: true, role: "MODERATOR", listed: false })).toBe(true);
    expect(mayReadChannel({ isPrivate: true, role: "GUEST", listed: true })).toBe(true);
    expect(mayReadChannel({ isPrivate: true, role: "GUEST", listed: false })).toBe(false);
  });
});

describe.each(matrix)("a $person asking for the $channel channel", ({ channel, person, reads }) => {
  const id = channelId(channel);
  const who = cast[person];

  it(`${reads ? "reads" : "does not read"} it (canReadChannel)`, async () => {
    expect(await canReadChannel(who, id)).toBe(reads);
  });

  it(`${reads ? "gets" : "does not get"} it as a channel of the server (findReadableChannel)`, async () => {
    const found = await findReadableChannel(who, SERVER, id);
    expect(found?.id ?? null).toBe(reads ? id : null);
  });

  it("never gets it under another server's address, whoever they are", async () => {
    expect(await findReadableChannel(who, "s2", id)).toBeNull();
  });

  it(`${reads ? "has" : "has not"} it among the channels of the server`, async () => {
    expect((await readableChannelIds(who, SERVER)).includes(id)).toBe(reads);
    expect((await listReadableChannels(who, SERVER)).some((c) => c.id === id)).toBe(reads);
  });
});

describe("a channel that is not there", () => {
  it("is read by nobody, owner included, and answers like a private one the person may not read", async () => {
    expect(await canReadChannel(cast.owner, "no-such-channel")).toBe(false);
    expect(await findReadableChannel(cast.owner, SERVER, "no-such-channel")).toBeNull();
    expect(await findReadableChannel(cast.outsider, SERVER, PRIVATE)).toEqual(await findReadableChannel(cast.outsider, SERVER, "no-such-channel"));
  });
});

describe("the channels of the server, person by person", () => {
  it.each([
    ["owner", [PUBLIC, PRIVATE]],
    ["moderator", [PUBLIC, PRIVATE]],
    ["member", [PUBLIC, PRIVATE]],
    ["outsider", [PUBLIC]],
    ["stranger", []],
  ] as [Person, string[]][])("a %s reads %j", async (person, expected) => {
    expect((await readableChannelIds(cast[person], SERVER)).sort()).toEqual([...expected].sort());
    expect((await listReadableChannels(cast[person], SERVER)).map((c) => c.id).sort()).toEqual([...expected].sort());
  });
});

describe("what ends or starts a person's place", () => {
  it("is over at once when the guest is taken off the list", async () => {
    expect(await canReadChannel(cast.member, PRIVATE)).toBe(true);
    await setChannelMembers(PRIVATE, []);
    expect(await canReadChannel(cast.member, PRIVATE)).toBe(false);
    expect(await readableChannelIds(cast.member, SERVER)).toEqual([PUBLIC]);
  });

  it("starts at once when a guest is put on the list, and the history is theirs from the first question", async () => {
    db.post(PRIVATE, cast.member, "written before otto was let in");
    expect(await canReadChannel(cast.outsider, PRIVATE)).toBe(false);
    await setChannelMembers(PRIVATE, [`member-${cast.member}-${SERVER}`, `member-${cast.outsider}-${SERVER}`]);
    expect(await canReadChannel(cast.outsider, PRIVATE)).toBe(true);
    expect(db.messages.filter((m) => m.channelId === PRIVATE)).toHaveLength(1);
  });

  it("goes with the membership: a person who is removed from the server reads nothing in it", async () => {
    await db.prisma.member.deleteMany({ where: { id: `member-${cast.member}-${SERVER}`, serverId: SERVER } });
    expect(await canReadChannel(cast.member, PRIVATE)).toBe(false);
    expect(await canReadChannel(cast.member, PUBLIC)).toBe(false);
    expect(await readableChannelIds(cast.member, SERVER)).toEqual([]);
  });

  it("follows the role: a moderator made a guest loses the channel they were not listed on, a guest made a moderator gains it", async () => {
    db.members.find((m) => m.userId === cast.moderator)!.role = "GUEST";
    expect(await canReadChannel(cast.moderator, PRIVATE)).toBe(false);
    db.members.find((m) => m.userId === cast.outsider)!.role = "MODERATOR";
    expect(await canReadChannel(cast.outsider, PRIVATE)).toBe(true);
  });

  it("is asked again on every call: a channel made private under a person's feet is closed to them the next time", async () => {
    expect(await canReadChannel(cast.outsider, PUBLIC)).toBe(true);
    db.channels.find((c) => c.id === PUBLIC)!.isPrivate = true;
    expect(await canReadChannel(cast.outsider, PUBLIC)).toBe(false);
    expect(await canReadChannel(cast.moderator, PUBLIC)).toBe(true);
  });
});

describe("who may hear an event about a channel", () => {
  it("is everyone, written as null, for a public channel", async () => {
    expect(await channelAudience(PUBLIC)).toBeNull();
  });

  it("is the owner, the moderators and the listed members for a private one, each once", async () => {
    expect([...(await channelAudience(PRIVATE))!].sort()).toEqual([cast.moderator, cast.member, cast.owner].sort());
  });

  it("is nobody for a channel that is gone", async () => {
    expect(await channelAudience("no-such-channel")).toEqual([]);
  });

  it("is written out for the comparison before and after a change: null is every member of the server", () => {
    expect(audienceIds(null, ["a", "b"])).toEqual(["a", "b"]);
    expect(audienceIds(["a"], ["a", "b"])).toEqual(["a"]);
  });

  it("keeps of a list of people only those who read the channel", async () => {
    const everyone = [cast.owner, cast.moderator, cast.member, cast.outsider];
    expect((await filterChannelReaders(PRIVATE, everyone)).sort()).toEqual([cast.moderator, cast.member, cast.owner].sort());
    expect(await filterChannelReaders(PUBLIC, everyone)).toEqual(everyone);
  });
});

describe("the list of a private channel", () => {
  it("is made of guests who are members of the server: the owner and the moderators are never written", async () => {
    const ids = await listedMemberIds(SERVER, [cast.member, cast.outsider, cast.moderator, cast.owner, cast.member]);
    expect(ids.sort()).toEqual([`member-${cast.member}-${SERVER}`, `member-${cast.outsider}-${SERVER}`].sort());
  });

  it("refuses a person who is not a member of this server, even one who is a member of another", async () => {
    await expect(listedMemberIds(SERVER, [cast.stranger])).rejects.toBeInstanceOf(UnknownMemberError);
    await expect(listedMemberIds(SERVER, ["nobody"])).rejects.toBeInstanceOf(UnknownMemberError);
  });
});
