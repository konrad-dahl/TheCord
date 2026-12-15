// The rules of the three levels as pure functions, and the client's live picture of what is unread under each of them.
// The routes run the same rules over the in-memory database in notification-settings-api.test.ts.
import { describe, expect, it } from "vitest";
import {
  alertsFor,
  applyLevel,
  isNotificationLevel,
  levelFor,
  resolveLevel,
  toServerSettings,
  type NotificationLevel,
} from "@/lib/notification-levels";
import { applyUnreadEvent, type UnreadMap } from "@/lib/realtime/unread";
import type { RealtimeMessage, WireEvent } from "@/lib/realtime/bus";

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

describe("whether a new message raises an alert", () => {
  const follows = (level: NotificationLevel, explicit = true) => ({ level, explicit });

  it("all messages, chosen: a mention, a reply and a plain message", () => {
    expect(alertsFor(follows("ALL"), "mention")).toBe(true);
    expect(alertsFor(follows("ALL"), "reply")).toBe(true);
    expect(alertsFor(follows("ALL"), "message")).toBe(true);
  });

  it("all messages by default: a mention and a reply, and no noise for a plain message nobody asked to hear", () => {
    expect(alertsFor(follows("ALL", false), "mention")).toBe(true);
    expect(alertsFor(follows("ALL", false), "reply")).toBe(true);
    expect(alertsFor(follows("ALL", false), "message")).toBe(false);
  });

  it("mentions only: a mention and a reply, no plain message", () => {
    expect(alertsFor(follows("MENTIONS"), "mention")).toBe(true);
    expect(alertsFor(follows("MENTIONS"), "reply")).toBe(true);
    expect(alertsFor(follows("MENTIONS"), "message")).toBe(false);
  });

  it("muted: nothing", () => {
    for (const reason of ["mention", "reply", "message"] as const) expect(alertsFor(follows("MUTED"), reason)).toBe(false);
  });
});

describe("the client's live picture under each level", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 14, 9, minute, 0));
  const message = (over: Partial<RealtimeMessage> = {}): RealtimeMessage => ({
    id: "m1",
    clientId: "c1",
    content: "hej",
    status: "SENT",
    sentAt: at(1).toISOString(),
    sequence: 1,
    serverId: "s1",
    channelId: "c1",
    createdAt: at(1).toISOString(),
    member: { id: "m-bob", role: "GUEST", user: { id: "u-bob", name: "Bob" } },
    ...over,
  });
  const created = (m: RealtimeMessage): WireEvent => ({ type: "message.created", message: m });
  const empty: UnreadMap = { c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } };
  const viewing = (settings: ReturnType<typeof toServerSettings>) => ({ userId: "u-me", settings, isSeen: () => false });
  const reply = { id: "orig", excerpt: "my question", author: { id: "u-me", name: "Me", avatarId: null } };

  it("all messages: a plain message is unread", () => {
    expect(applyUnreadEvent(empty, created(message()), viewing(toServerSettings([]))).c1).toEqual({ unread: true, mentions: 0 });
  });

  it("mentions only: a plain message leaves the picture alone, a mention and a reply to the viewer do not", () => {
    const settings = toServerSettings([{ channelId: "c1", level: "MENTIONS" }]);
    expect(applyUnreadEvent(empty, created(message()), viewing(settings))).toBe(empty);
    expect(applyUnreadEvent(empty, created(message({ content: "hi <@u-me>" })), viewing(settings)).c1).toEqual({ unread: true, mentions: 1 });
    expect(applyUnreadEvent(empty, created(message({ replyToId: "orig", replyTo: reply })), viewing(settings)).c1).toEqual({ unread: true, mentions: 0 });
    // A reply to somebody else
    const other = { ...reply, author: { id: "u-carla", name: "Carla", avatarId: null } };
    expect(applyUnreadEvent(empty, created(message({ replyToId: "orig", replyTo: other })), viewing(settings))).toBe(empty);
  });

  it("muted: nothing changes, not even for a mention of the viewer", () => {
    const settings = toServerSettings([{ channelId: "c1", level: "MUTED" }]);
    expect(applyUnreadEvent(empty, created(message({ content: "<@u-me>" })), viewing(settings))).toBe(empty);
    expect(applyUnreadEvent(empty, created(message({ replyToId: "orig", replyTo: reply })), viewing(settings))).toBe(empty);
  });

  it("a muted server mutes the channels without a row of their own, and not the ones that have one", () => {
    const settings = toServerSettings([
      { channelId: null, level: "MUTED" },
      { channelId: "c2", level: "ALL" },
    ]);
    expect(applyUnreadEvent(empty, created(message({ channelId: "c1" })), viewing(settings))).toBe(empty);
    expect(applyUnreadEvent(empty, created(message({ channelId: "c2" })), viewing(settings)).c2.unread).toBe(true);
  });

  it("is the old picture when the page holds no settings", () => {
    expect(applyUnreadEvent(empty, created(message()), { userId: "u-me", isSeen: () => false }).c1.unread).toBe(true);
  });
});
