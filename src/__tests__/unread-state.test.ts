// The page's picture of what is unread, and the tab's title. The counts themselves are the device's (e2ee-channel-messages.test.ts).
import { describe, expect, it } from "vitest";
import { clearChannel, mentionsUser, titleWithMentions, totalMentions, withoutChannel, type UnreadMap } from "@/lib/realtime/unread";

describe("the page's picture", () => {
  const map: UnreadMap = { c1: { unread: true, mentions: 3 }, c2: { unread: false, mentions: 0 } };

  it("clears one channel, and returns the same map when there is nothing to clear", () => {
    expect(clearChannel(map, "c1")).toEqual({ c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } });
    expect(clearChannel(map, "c2")).toBe(map);
    expect(clearChannel(map, "nope")).toBe(map);
  });

  it("drops a channel that is gone, and returns the same map for one it does not hold", () => {
    expect(withoutChannel(map, "c1")).toEqual({ c2: map.c2 });
    expect(withoutChannel(map, "nope")).toBe(map);
  });

  it("adds up the mentions, and knows a mention of the viewer by their id", () => {
    expect(totalMentions(map)).toBe(3);
    expect(mentionsUser("hi <@u-me>", "u-me")).toBe(true);
    expect(mentionsUser("<@u-someone-else>", "u-me")).toBe(false);
  });
});

describe("the tab title", () => {
  it("carries the mention total in front while it is above zero", () => {
    expect(titleWithMentions("TheCord", 3)).toBe("(3) TheCord");
    expect(titleWithMentions("Servers - TheCord", 12)).toBe("(12) Servers - TheCord");
  });

  it("replaces an earlier total and drops it at zero", () => {
    expect(titleWithMentions("(3) TheCord", 4)).toBe("(4) TheCord");
    expect(titleWithMentions("(3) TheCord", 0)).toBe("TheCord");
    expect(titleWithMentions("TheCord", 0)).toBe("TheCord");
  });
});
