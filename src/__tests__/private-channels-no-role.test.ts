// @vitest-environment node
// With the encryption on, no role reads a private channel (audit F-12, D-0417: no hidden moderator access): the owner and the
// moderators read it only when they are listed on it, in every reader of the rule (src/lib/channel-access.ts). With the switch
// off the rule is the one the other private-channels tests hold it to.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db } = await vi.hoisted(async () => {
  const { createFakeSocialDb } = await import("./fake-social-db");
  return { db: createFakeSocialDb() };
});

vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));

import {
  canReadChannel,
  channelAudience,
  filterChannelReaders,
  findReadableChannel,
  listedMemberIds,
  listReadableChannels,
  mayReadChannel,
  readableChannelIds,
} from "@/lib/channel-access";
import { cast, PRIVATE, PUBLIC, SERVER, seatTheCast } from "./private-channels-cast";

beforeEach(() => {
  db.reset();
  seatTheCast(
    db,
    () => db.addServer(SERVER, cast.owner),
    (isPrivate) => {
      for (const id of [PUBLIC, PRIVATE]) db.addChannel(id, SERVER, { isPrivate: isPrivate(id) });
    },
  );
});
afterEach(() => vi.unstubAllEnvs());

const memberId = (who: keyof typeof cast) => `member-${cast[who]}-${SERVER}`;

describe("the rule with the encryption on", () => {
  beforeEach(() => vi.stubEnv("E2EE_ENABLED", "true"));

  it("lets nobody read a private channel by role: only the listed read it", () => {
    for (const role of ["OWNER", "MODERATOR", "GUEST"] as const) {
      expect(mayReadChannel({ isPrivate: true, role, listed: false }), role).toBe(false);
      expect(mayReadChannel({ isPrivate: true, role, listed: true }), role).toBe(true);
      expect(mayReadChannel({ isPrivate: false, role, listed: false }), role).toBe(true);
    }
  });

  it("shuts the unlisted owner and moderator out of every reader, and lets the listed guest in", async () => {
    for (const who of ["owner", "moderator"] as const) {
      expect(await canReadChannel(cast[who], PRIVATE)).toBe(false);
      expect(await findReadableChannel(cast[who], SERVER, PRIVATE)).toBeNull();
      expect(await readableChannelIds(cast[who], SERVER)).toEqual([PUBLIC]);
      expect((await listReadableChannels(cast[who], SERVER)).map((c) => c.id)).toEqual([PUBLIC]);
    }
    expect(await canReadChannel(cast.member, PRIVATE)).toBe(true);
    expect((await readableChannelIds(cast.member, SERVER)).sort()).toEqual([PUBLIC, PRIVATE].sort());
  });

  it("reads it for an owner or a moderator once they are listed, and not before", async () => {
    db.listOn(PRIVATE, cast.moderator);
    expect(await canReadChannel(cast.moderator, PRIVATE)).toBe(true);
    expect(await canReadChannel(cast.owner, PRIVATE)).toBe(false);
    db.listOn(PRIVATE, cast.owner);
    expect(await canReadChannel(cast.owner, PRIVATE)).toBe(true);
  });

  it("names only the listed as the audience of events about the channel", async () => {
    expect(await channelAudience(PRIVATE)).toEqual([cast.member]);
    db.listOn(PRIVATE, cast.moderator);
    expect((await channelAudience(PRIVATE))!.sort()).toEqual([cast.member, cast.moderator].sort());
    expect(await channelAudience(PUBLIC)).toBeNull();
  });

  it("lets a mention notify the listed only", async () => {
    expect(await filterChannelReaders(PRIVATE, [cast.owner, cast.moderator, cast.member, cast.outsider])).toEqual([cast.member]);
  });

  it("keeps the owner and the moderator on a list, since the listing is the only way in", async () => {
    expect((await listedMemberIds(SERVER, [cast.member, cast.moderator, cast.owner])).sort()).toEqual([memberId("member"), memberId("moderator"), memberId("owner")].sort());
  });
});

describe("the rule with the encryption off", () => {
  it("is the rule as before: the owner and the moderators read every private channel by role, and are left off a list", async () => {
    expect(mayReadChannel({ isPrivate: true, role: "MODERATOR", listed: false })).toBe(true);
    expect(await canReadChannel(cast.moderator, PRIVATE)).toBe(true);
    expect((await channelAudience(PRIVATE))!.sort()).toEqual([cast.member, cast.moderator, cast.owner].sort());
    expect(await listedMemberIds(SERVER, [cast.member, cast.moderator])).toEqual([memberId("member")]);
  });
});
