// The list of channels on the wire and in the client: its order, a move, and how the stream's events change it.
import { describe, expect, it } from "vitest";
import {
  applyChannelEvent,
  compareChannels,
  moveChannel,
  sortChannels,
  toRealtimeChannel,
} from "@/lib/realtime/channel";
import type { RealtimeChannel, RealtimeEvent } from "@/lib/realtime/bus";

function channel(id: string, name: string, position: number, minute = 0): RealtimeChannel {
  return { id, name, position, isPrivate: false, serverId: "server-a", createdAt: new Date(Date.UTC(2026, 11, 14, 9, minute)).toISOString() };
}

const general = channel("c1", "general", 0);
const critique = channel("c2", "critique", 1);
const assets = channel("c3", "assets", 2);
const list = [general, critique, assets];
const names = (channels: RealtimeChannel[]) => channels.map((c) => c.name);
const positions = (channels: RealtimeChannel[]) => channels.map((c) => c.position);

describe("toRealtimeChannel", () => {
  it("carries the public fields with the date as an ISO string, and nothing a row may hold besides", () => {
    const row = { id: "c1", name: "general", position: 0, serverId: "s1", createdAt: new Date("2026-12-14T09:00:00Z"), messages: [] };
    expect(toRealtimeChannel(row)).toEqual({
      id: "c1",
      name: "general",
      position: 0,
      topic: null,
      isPrivate: false,
      kind: "TEXT",
      serverId: "s1",
      createdAt: "2026-12-14T09:00:00.000Z",
    });
  });

  it("carries a voice channel's kind", () => {
    const row = { id: "c9", name: "lounge", position: 3, kind: "VOICE" as const, serverId: "s1", createdAt: new Date("2026-12-14T09:00:00Z") };
    expect(toRealtimeChannel(row).kind).toBe("VOICE");
  });
});

describe("the order of the list", () => {
  it("is by position first", () => {
    expect(names(sortChannels([assets, general, critique]))).toEqual(["general", "critique", "assets"]);
  });

  it("is by the day the channel was made when two share a position, and then by id", () => {
    const older = channel("b", "older", 1, 1);
    const newer = channel("a", "newer", 1, 2);
    expect(names(sortChannels([newer, older]))).toEqual(["older", "newer"]);
    const sameTimeA = channel("a", "x", 1, 5);
    const sameTimeB = channel("b", "y", 1, 5);
    expect(compareChannels(sameTimeA, sameTimeB)).toBeLessThan(0);
    expect(names(sortChannels([sameTimeB, sameTimeA]))).toEqual(["x", "y"]);
  });

  it("sorts a copy and leaves the list it was given as it was", () => {
    const input = [assets, general];
    sortChannels(input);
    expect(input).toEqual([assets, general]);
  });
});

describe("moveChannel", () => {
  it("moves a channel up and numbers the list 0, 1, 2 again", () => {
    const moved = moveChannel(list, "c3", 0);
    expect(names(moved)).toEqual(["assets", "general", "critique"]);
    expect(positions(moved)).toEqual([0, 1, 2]);
  });

  it("moves a channel down", () => {
    const moved = moveChannel(list, "c1", 2);
    expect(names(moved)).toEqual(["critique", "assets", "general"]);
    expect(positions(moved)).toEqual([0, 1, 2]);
  });

  it("clamps a place past either end", () => {
    expect(names(moveChannel(list, "c1", 99))).toEqual(["critique", "assets", "general"]);
    expect(names(moveChannel(list, "c3", -5))).toEqual(["assets", "general", "critique"]);
  });

  it("keeps the very same channel objects when nothing about them changes", () => {
    const moved = moveChannel(list, "c3", 0);
    expect(moved.find((c) => c.id === "c3")).not.toBe(assets); // moved, so renumbered
    expect(moveChannel(list, "c1", 0)[0]).toBe(general); // stays where it was
  });

  it("renumbers a list that had gaps in its positions", () => {
    const gappy = [channel("c1", "a", 0), channel("c2", "b", 4), channel("c3", "c", 9)];
    expect(positions(moveChannel(gappy, "c3", 1))).toEqual([0, 1, 2]);
  });

  it("leaves a list as it is for an id it does not hold", () => {
    expect(moveChannel(list, "nope", 0)).toBe(list);
  });
});

describe("applyChannelEvent", () => {
  const created = (c: RealtimeChannel): RealtimeEvent => ({ type: "channel.created", channel: c });
  const updated = (c: RealtimeChannel): RealtimeEvent => ({ type: "channel.updated", channel: c });
  const deleted = (c: RealtimeChannel): RealtimeEvent => ({ type: "channel.deleted", channel: c });

  it("channel.created puts the channel in its place: after the channel that shares its position and is older", () => {
    const gear = channel("c4", "gear", 1, 4);
    expect(names(applyChannelEvent(list, created(gear)))).toEqual(["general", "critique", "gear", "assets"]);
  });

  it("channel.created at the end of the list adds it last", () => {
    const gear = channel("c4", "gear", 3);
    expect(names(applyChannelEvent(list, created(gear)))).toEqual(["general", "critique", "assets", "gear"]);
  });

  it("channel.created for a channel the list holds changes nothing, and gives back the very same list", () => {
    expect(applyChannelEvent(list, created(critique))).toBe(list);
  });

  it("channel.updated replaces the channel: a rename", () => {
    const next = applyChannelEvent(list, updated({ ...critique, name: "reviews" }));
    expect(names(next)).toEqual(["general", "reviews", "assets"]);
  });

  it("channel.updated moves the channel to its new place", () => {
    const next = applyChannelEvent(list, updated({ ...assets, position: 0, createdAt: assets.createdAt }));
    // assets now shares position 0 with general; both were made in the same minute, so the id decides: c1 before c3
    expect(names(next)).toEqual(["general", "assets", "critique"]);
  });

  it("channel.updated for a channel the list does not hold adds it, so a missed create heals", () => {
    const gear = channel("c4", "gear", 3);
    expect(names(applyChannelEvent(list, updated(gear)))).toEqual(["general", "critique", "assets", "gear"]);
  });

  it("the same event twice gives the same list", () => {
    const event = updated({ ...critique, name: "reviews" });
    const once = applyChannelEvent(list, event);
    expect(applyChannelEvent(once, event)).toBe(once);
  });

  it("channel.deleted removes the channel", () => {
    expect(names(applyChannelEvent(list, deleted(critique)))).toEqual(["general", "assets"]);
  });

  it("channel.deleted for a channel the list does not hold gives back the very same list", () => {
    expect(applyChannelEvent(list, deleted(channel("c9", "gone", 5)))).toBe(list);
  });

  it("a message event is not about the list", () => {
    const message = { type: "message.deleted", message: { id: "m1" } } as unknown as RealtimeEvent;
    expect(applyChannelEvent(list, message)).toBe(list);
  });

  it("a member event is not about the list", () => {
    expect(applyChannelEvent(list, { type: "member.removed", userId: "u", memberId: "m" })).toBe(list);
  });
});
