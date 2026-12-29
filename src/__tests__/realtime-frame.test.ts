import { describe, expect, it, vi } from "vitest";
import { publish, subscribe, type RealtimeEvent } from "@/lib/realtime/bus";
import { oncePerEvent } from "@/lib/realtime/frame";

describe("an event's frame", () => {
  it("is written once for all the connections an event goes to, and again for the next event", () => {
    const write = vi.fn((event: RealtimeEvent) => JSON.stringify(event));
    const frame = oncePerEvent(write);
    const sent: string[] = [];
    const stops = [1, 2, 3].map(() => subscribe("s-frame", (event) => sent.push(frame(event))));

    publish("s-frame", { type: "server.updated", name: "One" });
    expect(write).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(Array(3).fill('{"type":"server.updated","name":"One"}'));

    publish("s-frame", { type: "server.updated", name: "Two" });
    expect(write).toHaveBeenCalledTimes(2);
    expect(sent.at(-1)).toBe('{"type":"server.updated","name":"Two"}');
    stops.forEach((stop) => stop());
  });
});
