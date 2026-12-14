// The presence state machine: connect, hide, idle, the reload grace and the last close. It runs on fake timers with a
// stand-in for the server lookup and the bus, so what is checked is when a change is announced and to whom.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_AFTER_MS, OFFLINE_GRACE_MS, createPresence } from "@/lib/realtime/presence";
import type { RealtimeEvent } from "@/lib/realtime/bus";

type Announced = { serverId: string; event: RealtimeEvent };

function setup(servers: Record<string, string[]> = { alice: ["s1", "s2"], bob: ["s1"] }) {
  const announced: Announced[] = [];
  const presence = createPresence({
    serversOf: async (userId) => servers[userId] ?? [],
    publish: (serverId, event) => announced.push({ serverId, event }),
  });
  /** What was announced about one person, in order, for one server. */
  const states = (userId: string, serverId = "s1") =>
    announced
      .filter((a) => a.serverId === serverId && a.event.type === "presence.changed" && a.event.userId === userId)
      .map((a) => (a.event.type === "presence.changed" ? a.event.state : null));
  const flush = () => vi.advanceTimersByTimeAsync(0);
  return { presence, announced, states, flush };
}

describe("presence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts offline: nobody connected is nobody heard of", () => {
    const { presence } = setup();
    expect(presence.stateOf("alice")).toBe("offline");
    expect(presence.snapshot(["alice", "bob"])).toEqual([
      { userId: "alice", state: "offline" },
      { userId: "bob", state: "offline" },
    ]);
  });

  it("is online as soon as a connection opens, and announces it to every server the member belongs to", async () => {
    const { presence, announced, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    await flush();

    expect(presence.stateOf("alice")).toBe("online");
    expect(announced).toEqual([
      { serverId: "s1", event: { type: "presence.changed", userId: "alice", state: "online" } },
      { serverId: "s2", event: { type: "presence.changed", userId: "alice", state: "online" } },
    ]);
  });

  it("stays online, and says nothing more, when a second connection opens", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.connect("alice", "c2", "tab2");
    await flush();
    expect(states("alice")).toEqual(["online"]);
  });

  it("stays online for five minutes after every tab is hidden, then turns idle", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.setTabVisible("alice", "tab1", false);

    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS - 1);
    expect(presence.stateOf("alice")).toBe("online");

    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(presence.stateOf("alice")).toBe("idle");
    expect(states("alice")).toEqual(["online", "idle"]);
  });

  it("does not turn idle while one tab is still visible", async () => {
    const { presence } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.connect("alice", "c2", "tab2");
    presence.setTabVisible("alice", "tab1", false);

    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS * 2);
    expect(presence.stateOf("alice")).toBe("online");
  });

  it("counts the five minutes from the moment the last visible tab is hidden", async () => {
    const { presence } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.connect("alice", "c2", "tab2");
    presence.setTabVisible("alice", "tab1", false);
    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS - 1000);
    presence.setTabVisible("alice", "tab2", false);

    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS - 1);
    expect(presence.stateOf("alice")).toBe("online");
    await vi.advanceTimersByTimeAsync(1);
    expect(presence.stateOf("alice")).toBe("idle");
  });

  it("returns to online at once when a tab becomes visible again, and the idle timer is gone", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.setTabVisible("alice", "tab1", false);
    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
    await flush();
    expect(presence.stateOf("alice")).toBe("idle");

    presence.setTabVisible("alice", "tab1", true);
    await flush();
    expect(presence.stateOf("alice")).toBe("online");

    presence.setTabVisible("alice", "tab1", false);
    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS - 1);
    expect(presence.stateOf("alice")).toBe("online"); // a new five minutes start; the old timer is gone
    expect(states("alice")).toEqual(["online", "idle", "online"]);
  });

  it("turns idle when the only visible tab closes and the hidden ones remain", async () => {
    const { presence } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.connect("alice", "c2", "tab2");
    presence.setTabVisible("alice", "tab2", false);

    presence.disconnect("alice", "c1");
    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
    expect(presence.stateOf("alice")).toBe("idle");
  });

  it("goes offline only after a short grace when the last connection closes", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.disconnect("alice", "c1");

    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS - 1);
    expect(presence.stateOf("alice")).toBe("online");

    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(presence.stateOf("alice")).toBe("offline");
    expect(states("alice")).toEqual(["online", "offline"]);
  });

  it("does not flicker on a reload: the new connection inside the grace keeps the member online and announces nothing", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    await flush();
    presence.disconnect("alice", "c1");
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS - 1000);
    presence.connect("alice", "c2", "tab2");

    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS * 2);
    expect(presence.stateOf("alice")).toBe("online");
    expect(states("alice")).toEqual(["online"]);
  });

  it("stays idle through the grace, then goes offline", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.setTabVisible("alice", "tab1", false);
    await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
    presence.disconnect("alice", "c1");
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS);
    await flush();
    expect(states("alice")).toEqual(["online", "idle", "offline"]);
  });

  it("does not go offline while another connection is open", async () => {
    const { presence } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.connect("alice", "c2", "tab2");
    presence.disconnect("alice", "c1");
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS * 3);
    expect(presence.stateOf("alice")).toBe("online");
  });

  it("is online again after being offline, and announces it", async () => {
    const { presence, states, flush } = setup();
    presence.connect("alice", "c1", "tab1");
    presence.disconnect("alice", "c1");
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS);
    await flush();
    presence.connect("alice", "c2", "tab2");
    await flush();
    expect(states("alice")).toEqual(["online", "offline", "online"]);
  });

  it("keeps each person's state apart, and announces a person only to their own servers", async () => {
    const { presence, states, flush } = setup();
    presence.connect("bob", "b1", "tabB");
    await flush();
    expect(presence.stateOf("alice")).toBe("offline");
    expect(states("bob", "s1")).toEqual(["online"]);
    expect(states("bob", "s2")).toEqual([]); // bob belongs to s1 only
  });

  it("ignores a visibility report for someone who is not connected, and a close it does not know", async () => {
    const { presence, announced, flush } = setup();
    presence.setTabVisible("alice", "tab1", false);
    presence.disconnect("alice", "nope");
    await flush();
    expect(presence.stateOf("alice")).toBe("offline");
    expect(announced).toEqual([]);
  });

  it("announces the state as it is once the servers are known, so two quick changes arrive in order", async () => {
    let release: (servers: string[]) => void = () => {};
    const announced: RealtimeEvent[] = [];
    const presence = createPresence({
      serversOf: () => new Promise<string[]>((resolve) => (release = resolve)),
      publish: (_serverId, event) => announced.push(event),
    });
    presence.connect("alice", "c1", "tab1");
    presence.disconnect("alice", "c1");
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS);
    release(["s1"]);
    await vi.advanceTimersByTimeAsync(0);
    // The lookup that was waiting saw her already offline, as announced before: there is nothing to say
    expect(announced).toEqual([]);
  });
});
