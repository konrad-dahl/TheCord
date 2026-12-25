import { describe, expect, it } from "vitest";
import { KEPT_FOR_MS, SWITCH_FOR_MS, forgetKept, keepChannels, noteSwitch, readKept } from "@/lib/kept-channels";
import type { ClientMessage } from "@/components/chat/ChatContainer";

const snapshot = { messages: [] as ClientMessage[], pins: [] as ClientMessage[], hasMore: true };

describe("kept channels", () => {
  it("hands what was kept to the same person on the same server", () => {
    keepChannels("u1", "s1", { snapshots: { c1: snapshot }, shown: null, opened: null });
    expect(Object.keys(readKept("u1", "s1")!.snapshots)).toEqual(["c1"]);
  });

  it("hands nothing to another person or another server", () => {
    keepChannels("u1", "s1", { snapshots: { c1: snapshot }, shown: null, opened: null });
    expect(readKept("u2", "s1")).toBeNull();
    expect(readKept("u1", "s2")).toBeNull();
  });

  it("lets go of it after a few minutes", () => {
    keepChannels("u1", "s1", { snapshots: { c1: snapshot }, shown: null, opened: null }, 1_000);
    expect(readKept("u1", "s1", 1_000 + KEPT_FOR_MS)).not.toBeNull();
    expect(readKept("u1", "s1", 1_001 + KEPT_FOR_MS)).toBeNull();
    expect(readKept("u1", "s1", 1_000)).toBeNull();
  });

  it("hands the opened channel on only to the channel tapped, and only for a few seconds", () => {
    const opened = { channelId: "c1", readAt: "2026-12-14T10:00:00.000Z" };
    keepChannels("u1", "s1", { snapshots: { c1: snapshot }, shown: null, opened }, 1_000);
    expect(readKept("u1", "s1", 1_500)!.opened).toBeNull();
    noteSwitch("u1", "s1", "c2", 2_000);
    expect(readKept("u1", "s1", 2_500)!.opened).toBeNull();
    noteSwitch("u1", "s1", "c1", 3_000);
    expect(readKept("u1", "s1", 3_500)!.opened).toEqual(opened);
    // A later write keeps the tap
    keepChannels("u1", "s1", { snapshots: { c1: snapshot }, shown: null, opened }, 3_600);
    expect(readKept("u1", "s1", 3_700)!.opened).toEqual(opened);
    expect(readKept("u1", "s1", 3_000 + SWITCH_FOR_MS + 1)!.opened).toBeNull();
  });

  it("keeps nothing when there is nothing to keep, and forgets everything on request", () => {
    keepChannels("u1", "s1", { snapshots: {}, shown: null, opened: null });
    expect(readKept("u1", "s1")).toBeNull();
    keepChannels("u1", "s1", { snapshots: { c1: snapshot }, shown: null, opened: null });
    forgetKept();
    expect(readKept("u1", "s1")).toBeNull();
  });
});
