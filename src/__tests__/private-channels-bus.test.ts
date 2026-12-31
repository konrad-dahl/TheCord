// @vitest-environment node
// Who the bus lets an event reach: isFor is asked of every connection before a byte is written, and toWire takes the
// audience off before the event leaves. The rule is the same for every event about a channel, so the table below runs it
// for each of them: no audience means everyone, a list means those on it, and an event that carries neither is for nobody.
import { describe, expect, it } from "vitest";
import { isFor, toWire, type RealtimeChannel, type RealtimeEvent } from "@/lib/realtime/bus";

const channel: RealtimeChannel = { id: "c1", name: "inner-circle", position: 1, isPrivate: true, serverId: "s1", createdAt: "2026-12-14T10:00:00.000Z" } as RealtimeChannel;
type Audience = readonly string[] | null;
const about: Record<string, (audience: Audience) => RealtimeEvent> = {
  "channel.created": (audience) => ({ type: "channel.created", channel, audience }),
  "channel.updated": (audience) => ({ type: "channel.updated", channel, audience }),
  "channel.deleted": (audience) => ({ type: "channel.deleted", channel, audience }),
  "voice.left": (audience) => ({ type: "voice.left", channelId: "c1", userId: "lina", audience }),
  typing: (audience) => ({ type: "typing", channelId: "c1", userId: "lina", audience }),
};

describe.each(Object.entries(about))("%s", (_type, make) => {
  it("reaches everyone when the audience is null, a public channel's", () => {
    expect(isFor(make(null), "anyone")).toBe(true);
  });

  it("reaches the people on the audience and no one else", () => {
    const event = make(["olga", "lina"]);
    expect(isFor(event, "olga")).toBe(true);
    expect(isFor(event, "lina")).toBe(true);
    expect(isFor(event, "otto")).toBe(false);
  });

  it("reaches nobody when the audience is empty, as for a channel that is gone", () => {
    expect(isFor(make([]), "olga")).toBe(false);
  });

  it("fails closed for an event that carries no audience at all", () => {
    const bare = { ...make(null) } as Record<string, unknown>;
    delete bare.audience;
    expect(isFor(bare as RealtimeEvent, "olga")).toBe(false);
  });

  it("goes out without its audience, which says who may not hear it", () => {
    const wire = toWire(make(["olga", "lina"]));
    expect(wire).not.toHaveProperty("audience");
    expect(JSON.stringify(wire)).not.toContain("olga");
  });
});

describe("the events about one person or the whole server", () => {
  it("is for the person a member.timedout or a voice.moved is about, and for no one else", () => {
    const timedOut: RealtimeEvent = { type: "member.timedout", userId: "lina", until: null, reason: null };
    const moved: RealtimeEvent = { type: "voice.moved", userId: "lina", channelId: "c1" };
    for (const event of [timedOut, moved]) {
      expect(isFor(event, "lina")).toBe(true);
      expect(isFor(event, "olga")).toBe(false);
    }
  });

  it("is for everyone when a member is removed, goes online or the server is renamed, which name no channel", () => {
    const removed: RealtimeEvent = { type: "member.removed", userId: "lina", memberId: "member-1" };
    const presence: RealtimeEvent = { type: "presence.changed", userId: "lina", state: "online" };
    const renamed: RealtimeEvent = { type: "server.updated", name: "Weekend crew" };
    for (const event of [removed, presence, renamed]) expect(isFor(event, "olga")).toBe(true);
  });
});

describe("a channel on the wire", () => {
  it("says whether it is private, so a client can draw its lock", () => {
    const wire = toWire({ type: "channel.updated", channel, audience: ["olga"] });
    expect(wire).toMatchObject({ type: "channel.updated", channel: { id: "c1", isPrivate: true } });
  });
});
