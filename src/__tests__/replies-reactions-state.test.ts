// The pure parts: how the list and the chips take in reaction and delete events, the public shape built from rows, the
// quote's excerpt, and a message that answers nothing or has no reactions in a row from an older query.
import { describe, expect, it } from "vitest";
import { applyRealtimeEvent, mergeSnapshot, withoutMessage } from "@/lib/realtime/merge";
import type { RealtimeEvent, RealtimeMessage } from "@/lib/realtime/bus";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import { hasReacted, withReaction, withoutReaction, type ReactionGroup } from "@/lib/reactions";
import { excerpt } from "@/lib/reply";
import { groupReactions, toPublicMessage } from "@/lib/public-user";
import { toRealtimeMessage } from "@/lib/realtime/message";

const alice = { id: "alice", name: "Alice", avatarId: null };
const bob = { id: "bob", name: "Bob", avatarId: null };

function wire(id: string, minute: number, overrides: Partial<RealtimeMessage> = {}): RealtimeMessage {
  return {
    id,
    clientId: `client-${id}`,
    content: `content of ${id}`,
    status: "SENT",
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
    sequence: 1,
    serverId: "s1",
    channelId: "c1",
    createdAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
    member: { id: "member-alice", role: "GUEST", user: alice },
    replyToId: null,
    replyToDeleted: false,
    replyTo: null,
    editedAt: null,
    reactions: [],
    ...overrides,
  };
}
const listed = (id: string, minute: number, overrides: Partial<ClientMessage> = {}) => ({ ...wire(id, minute), ...overrides }) as ClientMessage;
const added = (messageId: string, user = bob, emoji = "👍"): RealtimeEvent => ({ type: "reaction.added", messageId, channelId: "c1", emoji, user });
const removed = (messageId: string, user = bob, emoji = "👍"): RealtimeEvent => ({ type: "reaction.removed", messageId, channelId: "c1", emoji, user });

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

describe("reaction events in the message list", () => {
  it("reaction.added puts the person on the message, and the same event twice changes nothing", () => {
    const list = [listed("a", 1), listed("b", 2)];
    const once = applyRealtimeEvent(list, added("b"));
    expect(once[1].reactions).toEqual([{ emoji: "👍", count: 1, users: [bob] }]);
    expect(once[0]).toBe(list[0]);
    expect(applyRealtimeEvent(once, added("b"))).toBe(once);
  });

  it("reaction.removed takes the person off, and the group goes with the last one", () => {
    const list = applyRealtimeEvent(applyRealtimeEvent([listed("a", 1)], added("a")), added("a", alice));
    const one = applyRealtimeEvent(list, removed("a"));
    expect(one[0].reactions).toEqual([{ emoji: "👍", count: 1, users: [alice] }]);
    expect(applyRealtimeEvent(one, removed("a", alice))[0].reactions).toEqual([]);
    expect(applyRealtimeEvent(one, removed("a"))).toBe(one);
  });

  it("ignores a reaction on a message the list does not hold", () => {
    const list = [listed("a", 1)];
    expect(applyRealtimeEvent(list, added("elsewhere"))).toBe(list);
    expect(applyRealtimeEvent(list, removed("elsewhere"))).toBe(list);
  });

  it("copes with a message that came from an older shape and has no reactions field", () => {
    const bare = { ...listed("a", 1) } as Partial<ClientMessage>;
    delete bare.reactions;
    expect(applyRealtimeEvent([bare as ClientMessage], added("a"))[0].reactions).toHaveLength(1);
  });

  it("message.updated carries the new text, the edited time and the reactions as the server holds them", () => {
    const list = [listed("a", 1, { reactions: [{ emoji: "👍", count: 1, users: [bob] }] })];
    const next = applyRealtimeEvent(list, {
      type: "message.updated",
      message: wire("a", 1, { content: "edited", editedAt: "2026-12-14T11:00:00.000Z", reactions: [{ emoji: "👍", count: 1, users: [bob] }] }),
    });
    expect(next[0]).toMatchObject({ content: "edited", editedAt: "2026-12-14T11:00:00.000Z" });
    expect(next[0].reactions).toHaveLength(1);
  });

  it("a fetched page brings the reactions as the server holds them", () => {
    const before = [listed("a", 1, { reactions: [{ emoji: "👍", count: 1, users: [bob] }] })];
    const page = [listed("a", 1, { reactions: [{ emoji: "🎉", count: 1, users: [alice] }] })];
    expect(mergeSnapshot(before, page)[0].reactions).toEqual([{ emoji: "🎉", count: 1, users: [alice] }]);
  });
});

describe("a deleted original in the message list", () => {
  const original = listed("orig", 1);
  const reply = listed("reply", 2, { replyToId: "orig", replyTo: { id: "orig", excerpt: "x", author: alice } });
  const other = listed("other", 3);

  it("keeps the reply, drops its link and marks it, so the quote reads Original message deleted", () => {
    const next = applyRealtimeEvent([original, reply, other], { type: "message.deleted", message: wire("orig", 1) });
    expect(next.map((m) => m.id)).toEqual(["reply", "other"]);
    expect(next[0]).toMatchObject({ replyToId: null, replyTo: null, replyToDeleted: true });
    expect(next[1]).toBe(other);
  });

  it("is what the delete done by this client does too", () => {
    expect(withoutMessage([original, reply], "orig")[0]).toMatchObject({ replyToDeleted: true });
    const list = [reply, other];
    expect(withoutMessage(list, "absent")).toBe(list);
  });

  it("deleting a reply leaves its original untouched", () => {
    const next = applyRealtimeEvent([original, reply], { type: "message.deleted", message: wire("reply", 2) });
    expect(next).toEqual([original]);
  });
});

describe("the public shape built from rows", () => {
  const row = (name: string | null, email: string, minute: number) => ({
    emoji: "👍",
    createdAt: new Date(Date.UTC(2026, 11, 14, 10, minute)),
    user: { id: `u-${email.split("@")[0]}`, name, email },
  });

  it("groups reaction rows by emoji in the order each emoji was first used, naming people without emails", () => {
    const groups = groupReactions([
      { ...row("Bob", "bob@example.test", 5), emoji: "🎉" },
      row("Alice", "alice@example.test", 1),
      row(null, "dmitri@example.test", 9),
      { ...row("Carla", "carla@example.test", 7), emoji: "🎉" },
    ]);
    expect(groups).toEqual([
      { emoji: "👍", count: 2, users: [{ id: "u-alice", name: "Alice", avatarId: null }, { id: "u-dmitri", name: "dmitri", avatarId: null }] },
      { emoji: "🎉", count: 2, users: [{ id: "u-bob", name: "Bob", avatarId: null }, { id: "u-carla", name: "Carla", avatarId: null }] },
    ]);
    expect(JSON.stringify(groups)).not.toContain("example.test");
  });

  const base = {
    id: "m1",
    clientId: "c1",
    content: "hi",
    status: "SENT",
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, 0)),
    sequence: 1,
    memberId: "mem1",
    serverId: "s1",
    channelId: "c1",
    createdAt: new Date(Date.UTC(2026, 11, 14, 10, 0)),
    member: null,
  };

  it("maps a row from a query that loaded no reply, edit or reaction columns", () => {
    expect(toPublicMessage(base)).toMatchObject({ replyToId: null, replyToDeleted: false, replyTo: null, editedAt: null, reactions: [] });
    const wired = toRealtimeMessage({ ...base, member: null } as never);
    expect(wired).toMatchObject({ replyToId: null, replyToDeleted: false, replyTo: null, editedAt: null, reactions: [] });
  });

  it("maps a reply, the edited time and the reactions, with the original's author in the public shape", () => {
    const mapped = toPublicMessage({
      ...base,
      replyToId: "orig",
      editedAt: new Date(Date.UTC(2026, 11, 14, 11, 0)),
      replyTo: { id: "orig", content: "Original text", member: { user: { id: "u-alice", name: "Alice", email: "alice@example.test" } } },
      reactions: [row("Bob", "bob@example.test", 3)],
    });
    expect(mapped.replyTo).toEqual({ id: "orig", excerpt: "Original text", author: { id: "u-alice", name: "Alice", avatarId: null } });
    expect(mapped.editedAt).toEqual(new Date(Date.UTC(2026, 11, 14, 11, 0)));
    expect(mapped.reactions).toEqual([{ emoji: "👍", count: 1, users: [{ id: "u-bob", name: "Bob", avatarId: null }] }]);
    expect(JSON.stringify(mapped)).not.toContain("example.test");
  });

  it("gives an original whose author left no author", () => {
    const mapped = toPublicMessage({ ...base, replyToId: "orig", replyTo: { id: "orig", content: "x", member: null } });
    expect(mapped.replyTo).toEqual({ id: "orig", excerpt: "x", author: null });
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
