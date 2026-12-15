import { describe, it, expect } from "vitest";
import { applyRealtimeEvent, mergeSnapshot } from "@/lib/realtime/merge";
import type { RealtimeEvent, RealtimeMessage } from "@/lib/realtime/bus";
import type { ClientMessage } from "@/components/chat/ChatContainer";

const author = { id: "member-1", role: "GUEST" as const, user: { id: "user-1", name: "Alice" } };

/** A message as the stream sends it; `minute` sets sentAt so tests can place it in the list. */
function wire(id: string, minute: number, overrides: Partial<RealtimeMessage> = {}): RealtimeMessage {
  return {
    id,
    clientId: "client-" + id,
    content: "content of " + id,
    status: "SENT",
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
    sequence: 1,
    serverId: "server-a",
    channelId: "channel-1",
    createdAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
    member: author,
    ...overrides,
  };
}

function listed(id: string, minute: number, overrides: Partial<ClientMessage> = {}): ClientMessage {
  return { ...wire(id, minute), ...overrides } as ClientMessage;
}

const created = (message: RealtimeMessage): RealtimeEvent => ({ type: "message.created", message });
const updated = (message: RealtimeMessage): RealtimeEvent => ({ type: "message.updated", message });
const deleted = (message: RealtimeMessage): RealtimeEvent => ({ type: "message.deleted", message });
const ids = (list: ClientMessage[]) => list.map((m) => m.id);

describe("Applying stream events to the message list", () => {
  describe("message.created", () => {
    it("adds a new message in its place in time", () => {
      const list = [listed("a", 1), listed("c", 3)];
      expect(ids(applyRealtimeEvent(list, created(wire("b", 2))))).toEqual(["a", "b", "c"]);
    });

    it("adds to an empty list", () => {
      expect(ids(applyRealtimeEvent([], created(wire("a", 1))))).toEqual(["a"]);
    });

    it("a duplicate create changes nothing, and gives back the same list", () => {
      const list = [listed("a", 1), listed("b", 2)];
      const once = applyRealtimeEvent(list, created(wire("b", 2)));
      expect(once).toBe(list);
      expect(ids(applyRealtimeEvent(once, created(wire("b", 2))))).toEqual(["a", "b"]);
    });

    it("does not let a late duplicate create undo an edit", () => {
      const list = [listed("a", 1, { content: "edited" })];
      const result = applyRealtimeEvent(list, created(wire("a", 1, { content: "original" })));
      expect(result[0].content).toBe("edited");
    });

    it("turns the sender's own pending message into the real one, once", () => {
      const pending = listed("temp", 2, { id: "client-b", clientId: "client-b", status: "PENDING" });
      const list = [listed("a", 1), pending];
      const result = applyRealtimeEvent(list, created(wire("b", 2, { clientId: "client-b" })));
      expect(result).toHaveLength(2);
      expect(result[1]).toMatchObject({ id: "b", clientId: "client-b", status: "SENT" });
    });

    it("also settles a message whose send had been marked failed", () => {
      const failed = listed("temp", 2, { id: "client-b", clientId: "client-b", status: "FAILED", error: "network" });
      const result = applyRealtimeEvent([failed], created(wire("b", 2, { clientId: "client-b" })));
      expect(result).toHaveLength(1);
      expect(result[0].status).toBe("SENT");
      expect(result[0].error).toBeUndefined();
    });

    it("orders messages sent in the same minute by the sender's sequence", () => {
      const list = [listed("a", 1, { sequence: 1 }), listed("c", 1, { sequence: 3 })];
      expect(ids(applyRealtimeEvent(list, created(wire("b", 1, { sequence: 2 }))))).toEqual(["a", "b", "c"]);
    });
  });

  describe("message.updated", () => {
    it("replaces the message where it stands", () => {
      const list = [listed("a", 1), listed("b", 2), listed("c", 3)];
      const result = applyRealtimeEvent(list, updated(wire("b", 2, { content: "edited" })));
      expect(ids(result)).toEqual(["a", "b", "c"]);
      expect(result[1].content).toBe("edited");
      expect(result[0]).toBe(list[0]);
      expect(result[2]).toBe(list[2]);
    });

    it("applying the same update twice gives the same list", () => {
      const list = [listed("a", 1)];
      const event = updated(wire("a", 1, { content: "edited" }));
      const once = applyRealtimeEvent(list, event);
      expect(applyRealtimeEvent(once, event)).toEqual(once);
    });

    it("adds an update of an id it has not seen, if it falls inside what is loaded", () => {
      const list = [listed("a", 1), listed("c", 3)];
      const result = applyRealtimeEvent(list, updated(wire("b", 2, { content: "edited" })));
      expect(ids(result)).toEqual(["a", "b", "c"]);
      expect(result[1].content).toBe("edited");
    });

    it("adds an update of an unknown id to an empty list", () => {
      expect(ids(applyRealtimeEvent([], updated(wire("a", 1))))).toEqual(["a"]);
    });

    it("ignores an update of an unknown id older than everything loaded, so no gap opens above the list", () => {
      const list = [listed("b", 2), listed("c", 3)];
      expect(applyRealtimeEvent(list, updated(wire("a", 1)))).toBe(list);
    });

    it("keeps an author the update no longer has as none", () => {
      const list = [listed("a", 1)];
      const result = applyRealtimeEvent(list, updated(wire("a", 1, { member: null })));
      expect(result[0].member).toBeNull();
    });
  });

  describe("message.deleted", () => {
    it("removes the message", () => {
      const list = [listed("a", 1), listed("b", 2), listed("c", 3)];
      expect(ids(applyRealtimeEvent(list, deleted(wire("b", 2))))).toEqual(["a", "c"]);
    });

    it("a delete of a message that is not in the list changes nothing", () => {
      const list = [listed("a", 1)];
      expect(applyRealtimeEvent(list, deleted(wire("zzz", 9)))).toBe(list);
    });

    it("a second delete of the same message changes nothing more", () => {
      const list = [listed("a", 1), listed("b", 2)];
      const once = applyRealtimeEvent(list, deleted(wire("b", 2)));
      expect(applyRealtimeEvent(once, deleted(wire("b", 2)))).toBe(once);
    });

    it("leaves the sender's own unsent messages alone", () => {
      const pending = listed("temp", 5, { id: "client-p", clientId: "client-p", status: "PENDING" });
      const list = [listed("a", 1), pending];
      expect(applyRealtimeEvent(list, deleted(wire("a", 1)))).toEqual([pending]);
    });
  });

  describe("member.removed", () => {
    it("detaches that member's messages from their author and leaves the others", () => {
      const other = { ...author, id: "member-2", user: { id: "user-2", name: "Bob" } };
      const list = [listed("a", 1), listed("b", 2, { member: other }), listed("c", 3)];
      const result = applyRealtimeEvent(list, { type: "member.removed", userId: "user-1", memberId: "member-1" });
      expect(result.map((m) => m.member?.id ?? null)).toEqual([null, "member-2", null]);
    });

    it("changes nothing when none of the listed messages is theirs", () => {
      const list = [listed("a", 1)];
      expect(applyRealtimeEvent(list, { type: "member.removed", userId: "user-9", memberId: "member-9" })).toBe(list);
    });
  });

  describe("event order", () => {
    it("create, edit, delete in a row ends with the message gone", () => {
      const events = [created(wire("a", 1)), updated(wire("a", 1, { content: "edited" })), deleted(wire("a", 1))];
      expect(events.reduce(applyRealtimeEvent, [] as ClientMessage[])).toEqual([]);
    });

    it("replaying the events a page already contains leaves the page as it is", () => {
      const page = [listed("a", 1, { content: "edited" }), listed("b", 2)];
      const replay = [created(wire("a", 1)), updated(wire("a", 1, { content: "edited" })), created(wire("b", 2))];
      expect(replay.reduce(applyRealtimeEvent, page)).toEqual(page);
    });
  });
});

describe("Taking in the recent page on (re)connect", () => {
  it("replaces the messages it held, so one deleted while the connection was down is gone", () => {
    const prev = [listed("a", 1), listed("b", 2), listed("c", 3)];
    const page = [listed("a", 1), listed("c", 3), listed("d", 4)];
    expect(ids(mergeSnapshot(prev, page))).toEqual(["a", "c", "d"]);
  });

  it("marks what the server sent as sent", () => {
    const result = mergeSnapshot([], [listed("a", 1, { status: "PENDING" })]);
    expect(result[0].status).toBe("SENT");
  });

  it("keeps the messages this client is still sending or failed to send", () => {
    const pending = listed("temp-1", 5, { id: "client-p", clientId: "client-p", status: "PENDING" });
    const failed = listed("temp-2", 6, { id: "client-f", clientId: "client-f", status: "FAILED" });
    const result = mergeSnapshot([listed("a", 1), pending, failed], [listed("a", 1), listed("b", 2)]);
    expect(ids(result)).toEqual(["a", "b", "client-p", "client-f"]);
  });

  it("keeps a message being sent last when the device clock is ahead of the server's, and leaves it in place when the server's copy arrives", () => {
    // The device says 10:09, four minutes past the newest message the server has stamped (10:05)
    const pending = listed("temp", 9, { id: "client-p", clientId: "client-p", status: "PENDING", sequence: 7 });
    const before = [listed("a", 1), listed("b", 5), pending];
    expect(ids(mergeSnapshot(before, [listed("a", 1), listed("b", 5)]))).toEqual(["a", "b", "client-p"]);
    // A message of someone else arrives while it is sent: still above it
    const withOther = applyRealtimeEvent(before, created(wire("c", 6)));
    expect(ids(withOther)).toEqual(["a", "b", "c", "client-p"]);
    // The server stamped it 10:07: same place, now under its own id
    const sent = applyRealtimeEvent(withOther, created(wire("p", 7, { clientId: "client-p", sequence: 7 })));
    expect(ids(sent)).toEqual(["a", "b", "c", "p"]);
  });

  it("keeps a message being sent last when the device clock is behind the server's", () => {
    const pending = listed("temp", 0, { id: "client-p", clientId: "client-p", status: "PENDING", sequence: 7 });
    expect(ids(mergeSnapshot([pending], [listed("a", 1), listed("b", 5)]))).toEqual(["a", "b", "client-p"]);
  });

  it("does not show a message twice when the page already holds the one still being sent", () => {
    const pending = listed("temp", 2, { id: "client-b", clientId: "client-b", status: "PENDING" });
    const result = mergeSnapshot([pending], [listed("b", 2, { clientId: "client-b" })]);
    expect(result).toHaveLength(1);
  });

  describe("channel events", () => {
    const channel = { id: "channel-2", name: "critique", position: 1, serverId: "server-a", createdAt: "2026-12-14T09:00:00.000Z" };

    it("leave the messages as they are, and give back the very same list", () => {
      const list = [listed("a", 1)];
      for (const type of ["channel.created", "channel.updated", "channel.deleted"] as const) {
        expect(applyRealtimeEvent(list, { type, channel })).toBe(list);
      }
    });
  });
});
