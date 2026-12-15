// The channel name: what it may hold, how typing turns into a name (a space becomes a dash, as in Discord), and the
// schemas the channels routes and the channel list share.
import { describe, expect, it } from "vitest";
import {
  CHANNEL_NAME_MAX,
  DEFAULT_CHANNEL_NAME,
  channelNameSchema,
  createChannelSchema,
  toChannelName,
  typedChannelName,
  updateChannelSchema,
} from "@/lib/validations/channel";

const parse = (input: unknown) => channelNameSchema.safeParse(input);

describe("channelNameSchema", () => {
  it("accepts lowercase letters, digits and dashes", () => {
    for (const name of ["general", "design-2", "2027", "a", "a-b-c", "x".repeat(CHANNEL_NAME_MAX)]) {
      const result = parse(name);
      expect(result.success, name).toBe(true);
      if (result.success) expect(result.data).toBe(name);
    }
  });

  it("accepts the Swedish letters å, ä and ö", () => {
    for (const name of ["kök", "frågor", "åäö", "överraskning"]) {
      expect(parse(name).success, name).toBe(true);
    }
  });

  it("turns a space into a dash and runs of space into one", () => {
    expect(parse("weekend plans")).toMatchObject({ success: true, data: "weekend-plans" });
    expect(parse("a  b   c")).toMatchObject({ success: true, data: "a-b-c" });
    expect(parse("a\tb")).toMatchObject({ success: true, data: "a-b" });
  });

  it("drops the space around the name", () => {
    expect(parse("  general  ")).toMatchObject({ success: true, data: "general" });
  });

  it("writes capitals as lowercase, as Discord does", () => {
    expect(parse("My Channel")).toMatchObject({ success: true, data: "my-channel" });
    expect(parse("KÖK")).toMatchObject({ success: true, data: "kök" });
  });

  it("joins a letter and its combining mark into the single Swedish letter", () => {
    // "a" + ring above, "o" + diaeresis: what some keyboards and pasted text produce
    expect(parse("kök")).toMatchObject({ success: true, data: "kök" });
    expect(parse("å")).toMatchObject({ success: true, data: "å" });
  });

  it("rejects an empty name and a name of only space", () => {
    for (const name of ["", "   ", "\t"]) {
      const result = parse(name);
      expect(result.success, JSON.stringify(name)).toBe(false);
      if (!result.success) expect(result.error.issues[0].message).toBe("Channel name cannot be empty");
    }
  });

  it("rejects a name longer than 32 characters, and says so", () => {
    const result = parse("x".repeat(CHANNEL_NAME_MAX + 1));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toBe("Channel name must be 32 characters or less");
  });

  it("counts the 32 characters after the space has become dashes", () => {
    expect(parse(`${"x".repeat(15)} ${"y".repeat(16)}`).success).toBe(true); // 32
    expect(parse(`${"x".repeat(16)} ${"y".repeat(16)}`).success).toBe(false); // 33
  });

  it("rejects characters outside letters, digits and dashes", () => {
    for (const name of ["a_b", "a.b", "a/b", "#general", "a!", "a@b", "a:b", "😀", "ü", "é", "日本"]) {
      const result = parse(name);
      expect(result.success, name).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toBe("Channel name may only use lowercase letters, digits and dashes");
      }
    }
  });

  it("rejects what is not text", () => {
    for (const value of [undefined, null, 5, {}, []]) expect(parse(value).success).toBe(false);
  });
});

describe("toChannelName and typedChannelName", () => {
  it("toChannelName is the rule applied to a finished name", () => {
    expect(toChannelName(" Weekend  Plans ")).toBe("weekend-plans");
  });

  it("typedChannelName keeps a space that ends the text as a dash, so the field shows the name at every keystroke", () => {
    expect(typedChannelName("weekend")).toBe("weekend");
    expect(typedChannelName("weekend ")).toBe("weekend-");
    expect(typedChannelName("weekend plans")).toBe("weekend-plans");
    expect(typedChannelName("Weekend Plans")).toBe("weekend-plans");
  });
});

describe("createChannelSchema and updateChannelSchema", () => {
  it("create takes a name and normalises it", () => {
    expect(createChannelSchema.parse({ name: "Gear Talk" })).toEqual({ name: "gear-talk", kind: "TEXT" });
    expect(createChannelSchema.safeParse({}).success).toBe(false);
  });

  it("the first channel of every server is named general, and that is a valid name", () => {
    expect(DEFAULT_CHANNEL_NAME).toBe("general");
    expect(parse(DEFAULT_CHANNEL_NAME).success).toBe(true);
  });

  it("update takes a name, a position or both", () => {
    expect(updateChannelSchema.parse({ name: "gear" })).toEqual({ name: "gear" });
    expect(updateChannelSchema.parse({ position: 2 })).toEqual({ position: 2 });
    expect(updateChannelSchema.parse({ name: "gear", position: 0 })).toEqual({ name: "gear", position: 0 });
  });

  it("update needs at least one field", () => {
    const result = updateChannelSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toBe("At least one field must be provided");
  });

  it("update refuses a position that is negative or not a whole number", () => {
    expect(updateChannelSchema.safeParse({ position: -1 }).success).toBe(false);
    expect(updateChannelSchema.safeParse({ position: 1.5 }).success).toBe(false);
    expect(updateChannelSchema.safeParse({ position: "1" }).success).toBe(false);
  });

  it("update validates the name it is given", () => {
    expect(updateChannelSchema.safeParse({ name: "no_way" }).success).toBe(false);
  });
});
