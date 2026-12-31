// The pure parts of the message list: how the chips take in a reaction of the viewer's own, what a deleted original and a member who is
// gone do to the messages on show, their order, and the quote's excerpt.
import { describe, expect, it } from "vitest";
import { compareMessages, withoutMembership, withoutMessage, withOwnReaction } from "@/lib/realtime/merge";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import { hasReacted, withReaction, withoutReaction, type ReactionGroup } from "@/lib/reactions";
import { excerpt } from "@/lib/reply";

const alice = { id: "alice", name: "Alice", avatarId: null };
const bob = { id: "bob", name: "Bob", avatarId: null };

/** A message of Alice's; `minute` places it in time. */
function listed(id: string, minute: number, overrides: Partial<ClientMessage> = {}): ClientMessage {
  const at = new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString();
  return {
    id,
    clientId: `client-${id}`,
    content: `content of ${id}`,
    status: "SENT",
    sentAt: at,
    sequence: 1,
    serverId: "s1",
    channelId: "c1",
    createdAt: at,
    member: { id: "member-alice", role: "GUEST", user: alice },
    author: alice,
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: null,
    reactions: [],
    ...overrides,
  };
}

describe("the reaction groups", () => {
  it("adds a person to an emoji's group, or starts a group for a new emoji", () => {
    const one = withReaction([], "👍", alice);
    expect(one).toEqual([{ emoji: "👍", count: 1, users: [alice] }]);
    expect(withReaction(one, "👍", bob)).toEqual([{ emoji: "👍", count: 2, users: [alice, bob] }]);
    expect(withReaction(one, "🎉", bob).map((g) => g.emoji)).toEqual(["👍", "🎉"]);
  });

  it("adding the same person twice gives back the very same groups", () => {
    const one = withReaction([], "👍", alice);
    expect(withReaction(one, "👍", alice)).toBe(one);
  });

  it("takes a person out, drops an empty group, and leaves the rest alone", () => {
    const groups: ReactionGroup[] = [
      { emoji: "👍", count: 2, users: [alice, bob] },
      { emoji: "🎉", count: 1, users: [bob] },
    ];
    expect(withoutReaction(groups, "👍", "alice")).toEqual([
      { emoji: "👍", count: 1, users: [bob] },
      { emoji: "🎉", count: 1, users: [bob] },
    ]);
    expect(withoutReaction(groups, "🎉", "bob").map((g) => g.emoji)).toEqual(["👍"]);
    expect(withoutReaction(groups, "🎉", "alice")).toBe(groups);
    expect(withoutReaction(groups, "🔥", "alice")).toBe(groups);
  });

  it("tells whether a person used an emoji", () => {
    const groups = withReaction([], "👍", alice);
    expect(hasReacted(groups, "👍", "alice")).toBe(true);
    expect(hasReacted(groups, "👍", "bob")).toBe(false);
    expect(hasReacted(groups, "🎉", "alice")).toBe(false);
  });
});

describe("a reaction of the viewer's own in the message list", () => {
  it("puts the person on the message, and the same again changes nothing", () => {
    const list = [listed("a", 1), listed("b", 2)];
    const once = withOwnReaction(list, "b", "👍", bob, true);
    expect(once[1].reactions).toEqual([{ emoji: "👍", count: 1, users: [bob] }]);
    expect(once[0]).toBe(list[0]);
    expect(withOwnReaction(once, "b", "👍", bob, true)).toBe(once);
  });

  it("takes the person off, and the group goes with the last one", () => {
    const both = withOwnReaction(withOwnReaction([listed("a", 1)], "a", "👍", bob, true), "a", "👍", alice, true);
    const one = withOwnReaction(both, "a", "👍", bob, false);
    expect(one[0].reactions).toEqual([{ emoji: "👍", count: 1, users: [alice] }]);
    expect(withOwnReaction(one, "a", "👍", alice, false)[0].reactions).toEqual([]);
    expect(withOwnReaction(one, "a", "👍", bob, false)).toBe(one);
  });

  it("ignores a message the list does not hold, and copes with one that has no reactions field", () => {
    const list = [listed("a", 1, { reactions: undefined })];
    expect(withOwnReaction(list, "elsewhere", "👍", bob, true)).toBe(list);
    expect(withOwnReaction(list, "a", "👍", bob, true)[0].reactions).toHaveLength(1);
  });
});

describe("a deleted original in the message list", () => {
  const original = listed("orig", 1);
  const reply = listed("reply", 2, { replyToId: "orig", replyTo: { id: "orig", excerpt: "x", author: alice } });
  const other = listed("other", 3);

  it("keeps the reply, drops its link and marks it, so the quote reads Original message deleted", () => {
    const next = withoutMessage([original, reply, other], "orig");
    expect(next.map((m) => m.id)).toEqual(["reply", "other"]);
    expect(next[0]).toMatchObject({ replyToId: null, replyTo: null, replyToDeleted: true });
    expect(next[1]).toBe(other);
  });

  it("leaves the original of a deleted reply untouched, and a list without the message as it is", () => {
    expect(withoutMessage([original, reply], "reply")).toEqual([original]);
    const list = [reply, other];
    expect(withoutMessage(list, "absent")).toBe(list);
  });
});

describe("the open list when somebody's membership ends", () => {
  const theirs = listed("m1", 1, { member: { id: "member-bob", role: "GUEST", user: bob }, author: bob });
  const gone = { userId: "bob", memberId: "member-bob" };

  it("drops the membership of a kicked person's messages and keeps their name, also where only the membership named them", () => {
    for (const message of [theirs, { ...theirs, author: undefined }]) {
      const [after] = withoutMembership([message], gone);
      expect(after.member).toBeNull();
      expect(after.author).toEqual(bob);
    }
  });

  it("takes the name as well when the account was deleted, also from messages whose membership was already gone", () => {
    const earlier = { ...theirs, id: "m0", member: null };
    expect(withoutMembership([earlier, theirs], { ...gone, accountDeleted: true }).map((m) => [m.member, m.author])).toEqual([[null, null], [null, null]]);
  });

  it("leaves other people's messages alone", () => {
    const list = [listed("m2", 2)];
    expect(withoutMembership(list, { ...gone, accountDeleted: true })).toBe(list);
  });
});

describe("the order of the list", () => {
  const ids = (list: ClientMessage[]) => [...list].sort(compareMessages).map((m) => m.id);

  it("is by time, then by the sender's sequence", () => {
    expect(ids([listed("c", 3), listed("b", 2, { sequence: 2 }), listed("a", 2)])).toEqual(["a", "b", "c"]);
  });

  it("keeps a message being sent, or one that failed, last whatever the device's clock says", () => {
    const ahead = listed("ahead", 50, { status: "PENDING" });
    const behind = listed("behind", 0, { status: "FAILED" });
    expect(ids([ahead, listed("a", 1), behind, listed("b", 30)])).toEqual(["a", "b", "behind", "ahead"]);
  });
});

describe("the quote's excerpt", () => {
  it("keeps a short text as it is, on one line", () => {
    expect(excerpt("Hello there")).toBe("Hello there");
    expect(excerpt("one\n\ntwo   three")).toBe("one two three");
  });

  it("cuts a long text and says so", () => {
    const cut = excerpt("a".repeat(500));
    expect(cut).toBe(`${"a".repeat(140)}…`);
  });

  it("never cuts a mention token in half", () => {
    const text = `${"x".repeat(135)}<@user-with-a-long-id> and the rest`;
    const cut = excerpt(text);
    expect(cut).not.toContain("<@");
    expect(excerpt(`${"x".repeat(100)}<@u1> and the rest of the text goes on and on`)).toContain("<@u1>");
  });

  it("does not split an emoji", () => {
    expect(excerpt("😀".repeat(200), 10)).toBe(`${"😀".repeat(10)}…`);
  });
});
