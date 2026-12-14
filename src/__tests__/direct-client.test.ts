// How the browser holds direct messages: a wire message as the shared list takes it, an event applied to the open
// conversation's list, and an event applied to the list of conversations.
import { describe, expect, it } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import type { ConversationSummary } from "@/lib/direct";
import type { DirectEvent, DirectMessageWire } from "@/lib/realtime/direct";
import { applyDirectListEvent, applyDirectMessageEvent, sortConversations, toClientMessage } from "@/lib/realtime/direct-client";

const wire = (id: string, at: string, over: Partial<DirectMessageWire> = {}): DirectMessageWire => ({
  id,
  clientId: `client-${id}`,
  content: `text ${id}`,
  status: "SENT",
  sentAt: at,
  sequence: 1,
  conversationId: "c1",
  createdAt: at,
  editedAt: null,
  author: { id: "alice", name: "Alice" },
  ...over,
});
const created = (message: DirectMessageWire): DirectEvent => ({ type: "dm.created", message });

describe("toClientMessage", () => {
  it("is a message of the shared list: the author is the member, the conversation stands for the channel", () => {
    expect(toClientMessage(wire("m1", "2026-12-15T09:00:00.000Z"))).toMatchObject({
      id: "m1",
      status: "SENT",
      serverId: "",
      channelId: "c1",
      member: { id: "alice", role: "GUEST", user: { id: "alice", name: "Alice" } },
      replyTo: null,
      reactions: [],
    });
  });

  it("has no member for a deleted account, so the list reads Deleted user", () => {
    expect(toClientMessage(wire("m1", "2026-12-15T09:00:00.000Z", { author: null })).member).toBeNull();
  });
});

describe("applyDirectMessageEvent", () => {
  const first = toClientMessage(wire("m1", "2026-12-15T09:00:00.000Z"));

  it("adds a created message in order, and the same event twice changes nothing", () => {
    const second = wire("m2", "2026-12-15T09:01:00.000Z");
    const once = applyDirectMessageEvent([first], created(second), "c1");
    expect(once.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(applyDirectMessageEvent(once, created(second), "c1")).toBe(once);
  });

  it("turns the sender's own pending message into the real one", () => {
    const pending: ClientMessage = { ...first, id: "client-m2", clientId: "client-m2", status: "PENDING" };
    const next = applyDirectMessageEvent([first, pending], created(wire("m2", "2026-12-15T09:01:00.000Z")), "c1");
    expect(next.map((m) => [m.id, m.status])).toEqual([["m1", "SENT"], ["m2", "SENT"]]);
  });

  it("replaces an edited message and removes a deleted one", () => {
    const edited = applyDirectMessageEvent([first], { type: "dm.updated", message: wire("m1", first.sentAt, { content: "new", editedAt: "2026-12-15T09:05:00.000Z" }) }, "c1");
    expect(edited[0]).toMatchObject({ content: "new", editedAt: "2026-12-15T09:05:00.000Z" });
    expect(applyDirectMessageEvent(edited, { type: "dm.deleted", message: wire("m1", first.sentAt) }, "c1")).toEqual([]);
  });

  it("ignores another conversation's events and a read", () => {
    const list = [first];
    expect(applyDirectMessageEvent(list, created(wire("m9", first.sentAt, { conversationId: "c2" })), "c1")).toBe(list);
    expect(applyDirectMessageEvent(list, { type: "dm.deleted", message: wire("m9", first.sentAt) }, "c1")).toBe(list);
    expect(applyDirectMessageEvent(list, { type: "dm.read", conversationId: "c1", lastReadAt: first.sentAt }, "c1")).toBe(list);
  });
});

describe("the list of conversations", () => {
  const row = (id: string, at: string | null, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
    id,
    other: { id: `other-${id}`, name: `Person ${id}` },
    last: at ? { excerpt: "start", sentAt: at, authorId: `other-${id}` } : null,
    unread: 0,
    ...over,
  });

  it("sorts the newest message first and a conversation with none last", () => {
    const sorted = sortConversations([row("a", "2026-12-15T09:00:00.000Z"), row("b", null), row("c", "2026-12-15T10:00:00.000Z")]);
    expect(sorted.map((c) => c.id)).toEqual(["c", "a", "b"]);
  });

  it("moves the conversation of a new message to the top with its start and one more unread", () => {
    const list = [row("a", "2026-12-15T10:00:00.000Z"), row("b", "2026-12-15T09:00:00.000Z", { unread: 1 })];
    const next = applyDirectListEvent(list, created(wire("m1", "2026-12-15T11:00:00.000Z", { conversationId: "b", content: "a\n  new   one", author: { id: "other-b", name: "Person b" } })), "me", () => false)!;
    expect(next.map((c) => c.id)).toEqual(["b", "a"]);
    expect(next[0]).toMatchObject({ unread: 2, last: { excerpt: "a new one", authorId: "other-b" } });
  });

  it("does not count a message the viewer wrote, or one in the conversation on screen", () => {
    const list = [row("a", "2026-12-15T09:00:00.000Z")];
    const own = applyDirectListEvent(list, created(wire("m1", "2026-12-15T10:00:00.000Z", { conversationId: "a", author: { id: "me", name: "Me" } })), "me", () => false)!;
    expect(own[0].unread).toBe(0);
    const seen = applyDirectListEvent(list, created(wire("m2", "2026-12-15T10:00:00.000Z", { conversationId: "a" })), "me", (id) => id === "a")!;
    expect(seen[0].unread).toBe(0);
  });

  it("changes nothing for an event it already holds, and asks for a fetch for an unknown conversation", () => {
    const list = [row("a", "2026-12-15T10:00:00.000Z")];
    expect(applyDirectListEvent(list, created(wire("m1", "2026-12-15T10:00:00.000Z", { conversationId: "a" })), "me", () => false)).toBe(list);
    expect(applyDirectListEvent(list, created(wire("m2", "2026-12-15T11:00:00.000Z", { conversationId: "new" })), "me", () => false)).toBeNull();
  });
});
