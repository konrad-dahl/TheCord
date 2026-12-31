// The rules of the three levels as pure functions: which one a channel follows, and what it makes of the device's counts.
import { describe, expect, it } from "vitest";
import {
  applyLevel,
  isNotificationLevel,
  resolveLevel,
  toServerSettings,
} from "@/lib/notification-levels";

/** The level a channel follows, from the rows of one member. */
const levelFor = (rows: Parameters<typeof toServerSettings>[0], channelId: string) => resolveLevel(toServerSettings(rows), channelId).level;

describe("which level a channel follows", () => {
  it("is all messages, with nothing chosen, when there is no row at all", () => {
    expect(resolveLevel(toServerSettings([]), "c1")).toEqual({ level: "ALL", explicit: false });
  });

  it("is the server's row when the channel has none, and counts as chosen", () => {
    const settings = toServerSettings([{ channelId: null, level: "MUTED" }]);
    expect(resolveLevel(settings, "c1")).toEqual({ level: "MUTED", explicit: true });
  });

  it("is the channel's own row over the server's, in either direction", () => {
    const rows = [
      { channelId: null, level: "MUTED" as const },
      { channelId: "c1", level: "ALL" as const },
      { channelId: "c2", level: "MENTIONS" as const },
    ];
    expect(levelFor(rows, "c1")).toBe("ALL");
    expect(levelFor(rows, "c2")).toBe("MENTIONS");
    expect(levelFor(rows, "c3")).toBe("MUTED");
    expect(levelFor([{ channelId: null, level: "ALL" }, { channelId: "c1", level: "MUTED" }], "c1")).toBe("MUTED");
  });

  it("knows exactly the three levels", () => {
    expect(["ALL", "MENTIONS", "MUTED"].every(isNotificationLevel)).toBe(true);
    expect(["all", "NONE", "", null, undefined, 3].some(isNotificationLevel)).toBe(false);
  });
});

describe("what a level makes of the counts", () => {
  const counts = { unread: 5, mentions: 2, replies: 1 };

  it("all messages: unread and the mention count as they are", () => {
    expect(applyLevel("ALL", counts)).toEqual({ unread: true, mentions: 2 });
    expect(applyLevel("ALL", { unread: 0, mentions: 0, replies: 0 })).toEqual({ unread: false, mentions: 0 });
  });

  it("mentions only: unread for a mention or a reply, and never for plain messages", () => {
    expect(applyLevel("MENTIONS", counts)).toEqual({ unread: true, mentions: 2 });
    expect(applyLevel("MENTIONS", { unread: 5, mentions: 0, replies: 1 })).toEqual({ unread: true, mentions: 0 });
    expect(applyLevel("MENTIONS", { unread: 5, mentions: 0, replies: 0 })).toEqual({ unread: false, mentions: 0 });
  });

  it("muted: nothing, whatever the counts", () => {
    expect(applyLevel("MUTED", counts)).toEqual({ unread: false, mentions: 0 });
  });
});
