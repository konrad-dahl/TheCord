// What the channel routes accept of the new fields: isPrivate is a boolean and userIds a list of ids no longer than a
// private channel may list. Both are optional, so a channel made the way it was made before stays public.
import { describe, expect, it } from "vitest";
import { CHANNEL_MEMBERS_MAX, channelUserIdsSchema, createChannelSchema, updateChannelSchema } from "@/lib/validations/channel";

describe("createChannelSchema", () => {
  it("still takes a name alone, and gives no flag and no list: the channel is public", () => {
    expect(createChannelSchema.parse({ name: "general" })).toEqual({ name: "general", kind: "TEXT" });
  });

  it("takes the flag and the list", () => {
    expect(createChannelSchema.parse({ name: "backstage", isPrivate: true, userIds: ["u1", "u2"] })).toEqual({
      name: "backstage",
      kind: "TEXT",
      isPrivate: true,
      userIds: ["u1", "u2"],
    });
  });

  it.each([["yes"], [1], [null], ["true"]])("refuses %j as the flag", (isPrivate) => {
    expect(createChannelSchema.safeParse({ name: "backstage", isPrivate }).success).toBe(false);
  });
});

describe("updateChannelSchema", () => {
  it("counts the flag, or the list, as a change on its own", () => {
    expect(updateChannelSchema.safeParse({ isPrivate: false }).success).toBe(true);
    expect(updateChannelSchema.safeParse({ userIds: [] }).success).toBe(true);
    expect(updateChannelSchema.safeParse({}).success).toBe(false);
  });

  it("takes the flag with a name, a topic or a position in one request", () => {
    expect(updateChannelSchema.safeParse({ name: "backstage", isPrivate: true, userIds: ["u1"] }).success).toBe(true);
  });
});

describe("the list of people", () => {
  it("takes none, one and as many as a channel may list", () => {
    expect(channelUserIdsSchema.safeParse([]).success).toBe(true);
    expect(channelUserIdsSchema.safeParse(["u1"]).success).toBe(true);
    expect(channelUserIdsSchema.safeParse(Array.from({ length: CHANNEL_MEMBERS_MAX }, (_, i) => `u${i}`)).success).toBe(true);
  });

  it("refuses one person too many", () => {
    const result = channelUserIdsSchema.safeParse(Array.from({ length: CHANNEL_MEMBERS_MAX + 1 }, (_, i) => `u${i}`));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toContain(String(CHANNEL_MEMBERS_MAX));
  });

  it.each([["u1"], [[1]], [[""]], [[null]], [{ 0: "u1" }], [["x".repeat(65)]]])("refuses %j", (input) => {
    expect(channelUserIdsSchema.safeParse(input).success).toBe(false);
  });
});
