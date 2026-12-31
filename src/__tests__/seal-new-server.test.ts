// @vitest-environment node
// The switch the owner's device makes by itself (sealNewServer): what it sends, in which order, and what it does when a step
// fails. The routes and the real device behind it are in legacy-cutover.test.ts and e2ee-switched-server.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sealNewServer } from "@/lib/server-names";

const PLAIN = { server: { id: "s1", name: "Book club" }, channels: [{ id: "c1", name: "general" }] };

/** Everything that happened, in order. */
let log: string[];
let reads: unknown[];
let answers: { status: number; error?: string }[];
let sent: unknown[];

const names = {
  createKey: vi.fn(async () => void log.push("key")),
  publishKey: vi.fn(async () => void log.push("publish")),
  switchNames: vi.fn(async (server: { name: string }, channels: { id: string; name: string }[]) => {
    log.push("seal");
    return { server: `sealed ${server.name}`, channels: Object.fromEntries(channels.map((c) => [c.id, `sealed ${c.name}`])) } as never;
  }),
};
const fetch = vi.fn(async (input: string, init?: RequestInit) => {
  if (init?.method !== "POST") {
    log.push("read");
    return new Response(JSON.stringify({ names: reads.shift() }), { status: 200 });
  }
  log.push("switch");
  expect(input).toBe("/api/servers/s1/e2ee/switch");
  sent.push(JSON.parse(String(init.body)));
  const { status, error } = answers.shift()!;
  return new Response(JSON.stringify({ error }), { status });
});
const seal = () => sealNewServer({ serverId: "s1", groupId: "g1", names, fetch: fetch as never });

beforeEach(() => {
  vi.clearAllMocks();
  log = [];
  sent = [];
  reads = [PLAIN];
  answers = [{ status: 200 }];
});

describe("sealing a server's names", () => {
  it("puts the key in the group before anything is sealed under it, and sends sealed names alone", async () => {
    expect(await seal()).toEqual({ name: "Book club", sealedName: "sealed Book club" });
    expect(log).toEqual(["read", "key", "publish", "seal", "switch", "publish"]);
    expect(sent).toEqual([{ emptyOnly: true, names: { server: "sealed Book club", channels: { c1: "sealed general" } } }]);
  });

  it("switches nothing when the key cannot be put in the group", async () => {
    names.publishKey.mockRejectedValueOnce(new Error("offline"));
    await expect(seal()).rejects.toThrow("offline");
    expect(log).toEqual(["read", "key"]);
  });

  it("reads the channels again, once, when one was added or removed meanwhile", async () => {
    reads = [PLAIN, { ...PLAIN, channels: [...PLAIN.channels, { id: "c2", name: "plans" }] }];
    answers = [{ status: 409, error: "names_mismatch" }, { status: 200 }];
    expect(await seal()).not.toBeNull();
    expect(sent[1]).toMatchObject({ names: { channels: { c1: "sealed general", c2: "sealed plans" } } });

    reads = [PLAIN, PLAIN];
    answers = [{ status: 409, error: "names_mismatch" }, { status: 409, error: "names_mismatch" }];
    await expect(seal()).rejects.toThrow("409");
  });

  it("does nothing for a server that is switched already, before or during the call", async () => {
    reads = [undefined];
    expect(await seal()).toBeNull();
    expect(log).toEqual(["read"]);

    reads = [PLAIN];
    answers = [{ status: 409, error: "already_switched" }];
    expect(await seal()).toBeNull();
  });

  it("stands when the second sending of the key fails", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    names.publishKey.mockImplementationOnce(async () => void log.push("publish")).mockRejectedValueOnce(new Error("offline"));
    expect(await seal()).toEqual({ name: "Book club", sealedName: "sealed Book club" });
    quiet.mockRestore();
  });
});
