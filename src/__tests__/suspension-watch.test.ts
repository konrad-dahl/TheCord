// @vitest-environment node
// The look for suspended people who are still connected, as the running app does it: by itself, well within a minute, for the
// suspended person alone. A database that does not answer ends nobody's connection, and the look goes on at the next turn.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  suspended: new Set<string>(),
  calls: new Map<string, string>(),
  down: false,
  reads: 0,
  removed: [] as string[],
  dropped: [] as string[],
  mediaDownFor: "",
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: async ({ where }: { where: { AND: [unknown, { OR: [{ id: { in: string[] } }, unknown] }] } }) => {
        world.reads += 1;
        if (world.down) throw new Error("the database does not answer");
        return [...world.suspended]
          .filter((id) => where.AND[1].OR[0] && ((where.AND[1].OR[0] as { id: { in: string[] } }).id.in.includes(id) || world.calls.has(id)))
          .map((id) => ({ id, voice: world.calls.has(id) ? { channelId: world.calls.get(id), channel: { serverId: "s1" } } : null }));
      },
    },
  },
}));
vi.mock("@/lib/voice/config", () => ({ readVoiceConfig: () => ({}) }));
vi.mock("@/lib/voice/livekit", () => ({
  removeParticipant: async (_config: unknown, _room: string, identity: string) => {
    if (identity === world.mediaDownFor) throw new Error("the media server does not answer");
    world.removed.push(identity);
  },
}));
vi.mock("@/lib/voice-db", () => ({
  dropVoice: async (_serverId: string, ids: string[]) => {
    for (const id of ids) {
      world.dropped.push(id);
      world.calls.delete(id);
    }
  },
}));

import { listStreams, resetLimits } from "@/lib/limits";
import { registerGuardedStream, resetStreamGuard } from "@/lib/realtime/stream-guard";
import { startSuspensionWatch, WATCH_MS } from "@/lib/suspension-watch";

const globalState = globalThis as unknown as { thecordSuspensionWatch?: ReturnType<typeof setInterval> };
let closed: string[];
const open = (person: string) => registerGuardedStream(person, "s1", () => closed.push(person), { kind: "server" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  resetLimits();
  resetStreamGuard();
  world.suspended.clear();
  world.calls.clear();
  Object.assign(world, { down: false, reads: 0, removed: [], dropped: [], mediaDownFor: "" });
  closed = [];
  for (const person of ["anna", "bo", "cy"]) open(person);
  startSuspensionWatch();
});
afterEach(() => {
  clearInterval(globalState.thecordSuspensionWatch);
  globalState.thecordSuspensionWatch = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the look for suspended people", () => {
  it("ends the streams and the call of a suspended person within a minute, and nobody else's", async () => {
    world.calls.set("anna", "lounge").set("bo", "lounge");
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect(closed).toEqual([]);
    world.suspended.add("anna");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(closed).toEqual(["anna"]);
    expect(world.removed).toEqual(["anna"]);
    expect([...world.calls.keys()]).toEqual(["bo"]);
    expect(listStreams().map((s) => s.personId)).toEqual(["bo", "cy"]);
  });

  it("ends nobody's connection when the database does not answer, and looks again", async () => {
    world.suspended.add("anna");
    world.calls.set("anna", "lounge");
    world.down = true;
    await vi.advanceTimersByTimeAsync(5 * WATCH_MS);
    expect(world.reads).toBe(5);
    expect(closed).toEqual([]);
    expect(world.removed).toEqual([]);
    world.down = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect(closed).toEqual(["anna"]);
    expect(world.removed).toEqual(["anna"]);
  });

  it("goes on to the others when one call cannot be ended, and tries that one again", async () => {
    for (const person of ["anna", "bo"]) {
      world.suspended.add(person);
      world.calls.set(person, "lounge");
    }
    world.mediaDownFor = "anna";
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect([...closed].sort()).toEqual(["anna", "bo"]);
    expect(world.dropped).toEqual(["bo"]);
    world.mediaDownFor = "";
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect(world.dropped).toEqual(["bo", "anna"]);
  });

  it("runs once in a process, however often it is started", async () => {
    startSuspensionWatch();
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect(world.reads).toBe(1);
  });
});
