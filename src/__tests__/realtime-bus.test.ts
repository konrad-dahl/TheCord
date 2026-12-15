// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { publish, subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { toRealtimeMessage, type MessageWithAuthor } from "@/lib/realtime/message";

function created(id: string): RealtimeEvent {
  return {
    type: "message.created",
    message: {
      id,
      clientId: "client-" + id,
      content: "hello",
      status: "SENT",
      sentAt: "2026-12-14T10:00:00.000Z",
      sequence: 1,
      serverId: "server-a",
      createdAt: "2026-12-14T10:00:00.100Z",
      member: { id: "member-1", role: "GUEST", user: { id: "user-1", name: "Alice" } },
    },
    audience: null,
  };
}

describe("Realtime bus", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("delivers an event to the subscribers of that server only", () => {
    const inA = vi.fn();
    const inB = vi.fn();
    const stopA = subscribe("server-a", inA);
    const stopB = subscribe("server-b", inB);

    publish("server-a", created("m1"));

    expect(inA).toHaveBeenCalledTimes(1);
    expect(inA).toHaveBeenCalledWith(created("m1"));
    expect(inB).not.toHaveBeenCalled();

    stopA();
    stopB();
  });

  it("delivers to every subscriber of the server", () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = subscribe("server-a", first);
    const stopSecond = subscribe("server-a", second);

    publish("server-a", created("m1"));

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stopFirst();
    stopSecond();
  });

  it("stops delivering after unsubscribe, and leaves the others subscribed", () => {
    const stays = vi.fn();
    const leaves = vi.fn();
    const stopStays = subscribe("server-a", stays);
    const stopLeaves = subscribe("server-a", leaves);

    publish("server-a", created("m1"));
    stopLeaves();
    publish("server-a", created("m2"));

    expect(leaves).toHaveBeenCalledTimes(1);
    expect(stays).toHaveBeenCalledTimes(2);

    stopStays();
  });

  it("treats a second unsubscribe as nothing", () => {
    const handler = vi.fn();
    const stop = subscribe("server-a", handler);
    stop();
    expect(() => stop()).not.toThrow();

    publish("server-a", created("m1"));
    expect(handler).not.toHaveBeenCalled();
  });

  it("publishing to a server nobody listens to does nothing", () => {
    expect(() => publish("server-nobody", created("m1"))).not.toThrow();
  });

  it("lets a subscriber unsubscribe from inside its own handler without skipping the next one", () => {
    const next = vi.fn();
    const stopSelf = subscribe("server-a", () => stopSelf());
    const stopNext = subscribe("server-a", next);

    publish("server-a", created("m1"));

    expect(next).toHaveBeenCalledTimes(1);
    stopNext();
  });

  it("keeps delivering to the others when one subscriber throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const after = vi.fn();
    const stopBroken = subscribe("server-a", () => {
      throw new Error("broken subscriber");
    });
    const stopAfter = subscribe("server-a", after);

    expect(() => publish("server-a", created("m1"))).not.toThrow();

    expect(after).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    stopBroken();
    stopAfter();
  });

  it("is one bus on globalThis: a second copy of the module shares the subscribers", async () => {
    const received = vi.fn();
    const stop = subscribe("server-a", received);

    // What two route bundles amount to: the same file evaluated twice.
    vi.resetModules();
    const otherCopy = await import("@/lib/realtime/bus");
    expect(otherCopy.publish).not.toBe(publish);

    otherCopy.publish("server-a", created("m1"));
    expect(received).toHaveBeenCalledTimes(1);

    // And the other way round: a subscriber made through the second copy hears the first.
    const fromOther = vi.fn();
    const stopOther = otherCopy.subscribe("server-b", fromOther);
    publish("server-b", created("m2"));
    expect(fromOther).toHaveBeenCalledTimes(1);

    stop();
    stopOther();
  });
});

describe("Realtime event shape", () => {
  const row: MessageWithAuthor = {
    id: "msg-1",
    clientId: "client-1",
    content: "Hej",
    status: "SENT",
    sentAt: new Date("2026-12-14T10:00:00.000Z"),
    sequence: 7,
    memberId: "member-1",
    serverId: "server-a",
    createdAt: new Date("2026-12-14T10:00:00.250Z"),
    member: {
      id: "member-1",
      role: "MODERATOR",
      userId: "user-1",
      serverId: "server-a",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      user: { id: "user-1", name: "Alice", email: "alice@example.com" },
    },
  };

  it("carries the message as the clients list it: author, role, content, status, sentAt, sequence", () => {
    expect(toRealtimeMessage(row)).toEqual({
      id: "msg-1",
      clientId: "client-1",
      content: "Hej",
      status: "SENT",
      sentAt: "2026-12-14T10:00:00.000Z",
      sequence: 7,
      serverId: "server-a",
      createdAt: "2026-12-14T10:00:00.250Z",
      member: {
        id: "member-1",
        role: "MODERATOR",
        user: { id: "user-1", name: "Alice", avatarId: null },
      },
      author: { id: "user-1", name: "Alice", avatarId: null },
      replyToId: null,
      replyToDeleted: false,
      replyTo: null,
      editedAt: null,
      pinnedAt: null,
      reactions: [],
      attachments: [],
    });
  });

  it("never carries an email address, and falls back to the part before the @ when the author has no name", () => {
    const message = toRealtimeMessage(row);
    expect(JSON.stringify(message)).not.toContain("@");
    expect(message.member?.user).not.toHaveProperty("email");
    const unnamed = toRealtimeMessage({ ...row, member: { ...row.member, user: { id: "user-1", name: null, email: "alice@example.com" } } });
    expect(unnamed.member?.user).toEqual({ id: "user-1", name: "alice", avatarId: null });
    expect(JSON.stringify(unnamed)).not.toContain("example.com");
  });

  it("sends dates as ISO strings, so the event reads the same in process and after JSON", () => {
    const message = toRealtimeMessage(row);
    expect(typeof message.sentAt).toBe("string");
    expect(typeof message.createdAt).toBe("string");
    expect(JSON.parse(JSON.stringify(message))).toEqual(message);
  });

  it("has no author for a message whose account or membership is gone", () => {
    const message = toRealtimeMessage({ ...row, memberId: null, member: null });
    expect(message.member).toBeNull();
  });

  it("leaves out what the list does not show", () => {
    const message = toRealtimeMessage(row);
    expect(message).not.toHaveProperty("memberId");
    expect(message.member).not.toHaveProperty("userId");
    expect(message.member).not.toHaveProperty("serverId");
  });

  it("types every event the bus carries", () => {
    const events: RealtimeEvent[] = [
      { type: "message.created", message: toRealtimeMessage(row), audience: null },
      { type: "message.updated", message: toRealtimeMessage(row), audience: null },
      { type: "message.deleted", message: toRealtimeMessage(row), audience: null },
      { type: "member.removed", userId: "user-1", memberId: "member-1" },
    ];
    expect(events.map((e) => e.type)).toEqual([
      "message.created",
      "message.updated",
      "message.deleted",
      "member.removed",
    ]);
  });
});
