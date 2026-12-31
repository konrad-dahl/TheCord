// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { publish, subscribe, type RealtimeEvent } from "@/lib/realtime/bus";

function created(id: string): RealtimeEvent {
  return {
    type: "channel.created",
    channel: { id, name: "general", position: 0, topic: null, isPrivate: false, kind: "TEXT", serverId: "server-a", createdAt: "2026-12-14T10:00:00.100Z" },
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
