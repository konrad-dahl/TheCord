// The pure parts of unread: the baseline a member has read up to, the rules the server asks the database for (checked
// against rows with the fake database's matcher), the client's picture and its title.
import { describe, expect, it } from "vitest";
import { readBaseline, serverUnread, unreadWhere, type MembershipForUnread } from "@/lib/unread";
import {
  applyUnreadEvent,
  clearChannel,
  mentionsUser,
  titleWithMentions,
  totalMentions,
  type UnreadMap,
} from "@/lib/realtime/unread";
import type { RealtimeMessage, WireEvent } from "@/lib/realtime/bus";
import { matches } from "./fake-chat-db";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 14, 10, minute));

describe("readBaseline", () => {
  it("is the membership's day when there is no marker", () => {
    expect(readBaseline(at(5), undefined)).toEqual(at(5));
    expect(readBaseline(at(5), null)).toEqual(at(5));
  });

  it("is the marker once it is later than the membership", () => {
    expect(readBaseline(at(5), at(9))).toEqual(at(9));
  });

  it("is never earlier than the membership, whatever the marker says", () => {
    expect(readBaseline(at(5), at(2))).toEqual(at(5));
  });
});

describe("the rule asked of the database", () => {
  const membership: MembershipForUnread = {
    id: "m-me",
    userId: "u-me",
    serverId: "s1",
    role: "GUEST",
    createdAt: at(10),
    reads: [{ channelId: "c1", lastReadAt: at(20) }],
    server: {
      channels: [
        { id: "c1", isPrivate: false, members: [] },
        { id: "c2", isPrivate: false, members: [] },
        // A private channel this guest is not on: nothing in it is unread for them
        { id: "c-private", isPrivate: true, members: [] },
        // One they are listed on
        { id: "c-listed", isPrivate: true, members: [{ memberId: "m-me" }] },
      ],
    },
  };
  const where = unreadWhere([membership]);
  const message = (channelId: string, memberId: string | null, minute: number) => ({ channelId, memberId, createdAt: at(minute) });

  it("is unread when it is newer than the marker and someone else wrote it", () => {
    expect(matches(where, message("c1", "m-other", 21))).toBe(true);
    expect(matches(where, message("c1", null, 21))).toBe(true);
  });

  it("never counts the member's own message", () => {
    expect(matches(where, message("c1", "m-me", 21))).toBe(false);
  });

  it("does not count a message at or before the marker", () => {
    expect(matches(where, message("c1", "m-other", 20))).toBe(false);
    expect(matches(where, message("c1", "m-other", 12))).toBe(false);
  });

  it("starts a channel with no marker at the membership: history from before is read", () => {
    expect(matches(where, message("c2", "m-other", 9))).toBe(false);
    expect(matches(where, message("c2", "m-other", 10))).toBe(false);
    expect(matches(where, message("c2", "m-other", 11))).toBe(true);
  });

  it("knows nothing of a channel outside the server", () => {
    expect(matches(where, message("c-elsewhere", "m-other", 30))).toBe(false);
  });

  it("knows nothing of a private channel the member is not on, and counts one they are listed on", () => {
    expect(matches(where, message("c-private", "m-other", 30))).toBe(false);
    expect(matches(where, message("c-listed", "m-other", 30))).toBe(true);
  });

  it("counts a private channel for a moderator whether or not they are listed", () => {
    const moderator = unreadWhere([{ ...membership, role: "MODERATOR" }]);
    expect(matches(moderator, message("c-private", "m-other", 30))).toBe(true);
  });
});

describe("serverUnread", () => {
  it("is a dot when any channel is unread, and the mentions of all channels added", () => {
    const state = new Map([
      ["c1", { unread: false, mentions: 0 }],
      ["c2", { unread: true, mentions: 2 }],
      ["c3", { unread: true, mentions: 1 }],
    ]);
    expect(serverUnread([{ id: "c1" }, { id: "c2" }, { id: "c3" }], state)).toEqual({ unread: true, mentions: 3 });
    expect(serverUnread([{ id: "c1" }], state)).toEqual({ unread: false, mentions: 0 });
    expect(serverUnread([], state)).toEqual({ unread: false, mentions: 0 });
  });
});

describe("the client's picture", () => {
  const message = (overrides: Partial<RealtimeMessage> = {}): RealtimeMessage => ({
    id: "m1",
    clientId: "c1",
    content: "hej",
    status: "SENT",
    sentAt: at(1).toISOString(),
    sequence: 1,
    serverId: "s1",
    channelId: "c2",
    createdAt: at(1).toISOString(),
    member: { id: "m-bob", role: "GUEST", user: { id: "u-bob", name: "Bob" } },
    ...overrides,
  });
  const created = (m: RealtimeMessage): WireEvent => ({ type: "message.created", message: m });
  const looking = (isSeen: boolean) => ({ userId: "u-me", isSeen: () => isSeen });
  const empty: UnreadMap = { c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } };

  it("marks the channel unread when someone else writes in it", () => {
    expect(applyUnreadEvent(empty, created(message()), looking(false)).c2).toEqual({ unread: true, mentions: 0 });
  });

  it("adds a mention when the message holds the viewer's token", () => {
    const once = applyUnreadEvent(empty, created(message({ content: "hi <@u-me>" })), looking(false));
    const twice = applyUnreadEvent(once, created(message({ id: "m2", content: "<@u-me> again" })), looking(false));
    expect(once.c2).toEqual({ unread: true, mentions: 1 });
    expect(twice.c2).toEqual({ unread: true, mentions: 2 });
    expect(mentionsUser("<@u-someone-else>", "u-me")).toBe(false);
  });

  it("leaves the picture alone for the viewer's own message and for a channel in view", () => {
    const own = message({ member: { id: "m-me", role: "GUEST", user: { id: "u-me", name: "Me" } } });
    expect(applyUnreadEvent(empty, created(own), looking(false))).toBe(empty);
    expect(applyUnreadEvent(empty, created(message({ content: "<@u-me>" })), looking(true))).toBe(empty);
  });

  it("counts a message with no author as someone else's", () => {
    expect(applyUnreadEvent(empty, created(message({ member: null })), looking(false)).c2.unread).toBe(true);
  });

  it("drops a deleted channel and ignores the other events", () => {
    const channel = { id: "c2", name: "x", position: 1, serverId: "s1", createdAt: at(0).toISOString() };
    expect(applyUnreadEvent(empty, { type: "channel.deleted", channel }, looking(false))).toEqual({ c1: empty.c1 });
    expect(applyUnreadEvent(empty, { type: "channel.read", channelId: "c2", lastReadAt: at(1).toISOString() }, looking(false))).toBe(empty);
  });

  it("clears one channel, and returns the same map when there is nothing to clear", () => {
    const map: UnreadMap = { c1: { unread: true, mentions: 3 }, c2: { unread: false, mentions: 0 } };
    expect(clearChannel(map, "c1")).toEqual({ c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } });
    expect(clearChannel(map, "c2")).toBe(map);
    expect(clearChannel(map, "nope")).toBe(map);
    expect(totalMentions(map)).toBe(3);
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
