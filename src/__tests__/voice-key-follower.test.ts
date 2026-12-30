// @vitest-environment node
// What keeps an encrypted call on the right key (lib/voice/key-follower.ts): when it asks the device again, what it tells the
// connection, and that the microphone is held whenever the key may not be good. The device and the connection are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_RETRY_MAX_MS, HOLD_RETRY_MIN_MS, KeyFollower, NEEDED_MIN_MS, PATIENCE_MS } from "@/lib/voice/key-follower";
import type { VoiceBlocked, VoiceEpochKey, VoiceHold, VoiceKeySignal } from "@/lib/voice/types";

/** The group as the device finds it: the epoch, whether it may send, and whether it answers. */
let epoch: number;
let groupId: string;
let blocked: VoiceBlocked | undefined;
let unvouched: string[] | undefined;
let lingering: true | undefined;
let lingered: boolean[];
let answer: () => Promise<void>;
let asked: number;
let listeners: Set<(signal: VoiceKeySignal) => void>;
let holds: (VoiceHold | null)[];
let people: string[];
/** What the connection was told, in order: the epoch it was given, or that no key is good. */
let told: (string | number)[];
let follower: KeyFollower;

const source = {
  enter: async () => ({ self: { userId: "me", deviceId: "phone" } }),
  key: async (): Promise<VoiceEpochKey> => {
    asked += 1;
    const now = { groupId, epoch, key: {} as CryptoKey, devices: [], ...(blocked && { blocked }), ...(unvouched && { unvouched }), ...(lingering && { lingering }) };
    await answer();
    return now;
  },
  subscribe: (listener: (signal: VoiceKeySignal) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
const connection = {
  rekey: vi.fn(async (key: VoiceEpochKey) => void told.push(key.blocked ? `blocked ${key.epoch}` : key.epoch)),
  suspend: vi.fn(async () => void told.push("suspend")),
};
const tell = async (signal: VoiceKeySignal) => {
  for (const listener of [...listeners]) listener(signal);
  await vi.advanceTimersByTimeAsync(0);
};
const moved = (to: number) => {
  epoch = to;
  return tell({ type: "epoch", groupId, epoch: to });
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const held = () => holds.at(-1) ?? null;

beforeEach(async () => {
  vi.useFakeTimers();
  [epoch, groupId, blocked, answer, asked] = [1, "g1", undefined, async () => {}, 0];
  listeners = new Set();
  holds = [];
  told = [];
  [lingering, lingered, unvouched, people] = [undefined, [], undefined, []];
  follower = new KeyFollower(source, "lounge", (hold, whose) => {
    holds.push(hold);
    people = whose;
  }, (now) => lingered.push(now));
});
afterEach(() => {
  follower.stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(listeners.size).toBe(0);
  vi.useRealTimers();
});

const follow = async () => {
  await follower.start();
  follower.attach(connection);
};

describe("when it asks the device again", () => {
  it("is on a newer epoch, another group, a removal and any other change, and not on the epoch it has", async () => {
    await follow();
    expect(asked).toBe(1);
    await tell({ type: "epoch", groupId: "g1", epoch: 1 });
    await tell({ type: "epoch", groupId: "g1", epoch: 0 });
    expect(asked).toBe(1);
    await moved(2);
    expect(told).toEqual([2]);
    groupId = "g2";
    await moved(0);
    await tell({ type: "removal" });
    await tell({ type: "changed" });
    expect(asked).toBe(5);
    expect(told).toEqual([2, 0, 0, 0]);
    expect(holds).toEqual([]);
  });

  it("does not miss what happens before there is a connection", async () => {
    await follower.start();
    await moved(2);
    expect(asked).toBe(1);
    follower.attach(connection);
    await pass(0);
    expect(told).toEqual([2]);
  });

  it("does not ask again for an epoch heard of before the connection that the first key already has", async () => {
    let come = () => {};
    answer = () => new Promise((resolve) => (come = resolve));
    const first = follower.start();
    await tell({ type: "epoch", groupId: "g1", epoch: 1 });
    come();
    await first;
    follower.attach(connection);
    await pass(10 * PATIENCE_MS);
    expect(asked).toBe(1);
    expect(holds).toEqual([]);
  });

  it("answers ten commits in a row with two fetches, the last of which has them all", async () => {
    await follow();
    answer = () => new Promise((resolve) => setTimeout(resolve, 100));
    for (let to = 2; to <= 11; to++) await moved(to);
    await pass(500);
    expect(asked).toBe(3);
    expect(told.at(-1)).toBe(11);
    expect(holds).toEqual([]);
  });

  it("is on sound that does not open, less and less often while that brings nothing new", async () => {
    await follow();
    for (let i = 0; i < 600; i++) {
      follower.needed();
      await pass(100);
    }
    // A minute of it: after 2, 4, 8, 16 seconds more, and not once a second
    expect(asked).toBeLessThanOrEqual(6);
    const before = asked;
    epoch = 2;
    await tell({ type: "changed" });
    follower.needed();
    await pass(NEEDED_MIN_MS);
    expect(asked).toBe(before + 2);
  });
});

describe("the microphone is held", () => {
  it.each(["owed_removal", "uncertified_device", "unknown_person"] as const)("while the key is blocked by %s, and asked about until it is not", async (why) => {
    await follow();
    blocked = why;
    await tell({ type: "removal" });
    expect(told).toEqual(["blocked 1"]);
    expect(held()).toBe(why);
    await pass(HOLD_RETRY_MIN_MS);
    expect(asked).toBe(3);
    expect(held()).toBe(why);
    blocked = undefined;
    // The commit that settles it is heard of, and there is no need to wait for the next try
    await moved(2);
    expect(told.at(-1)).toBe(2);
    expect(held()).toBeNull();
    await pass(10 * HOLD_RETRY_MAX_MS);
    expect(asked).toBe(4);
  });

  it("from the start when the first key is blocked", async () => {
    blocked = "owed_removal";
    await follow();
    expect(held()).toBe("owed_removal");
    blocked = undefined;
    await pass(HOLD_RETRY_MIN_MS);
    expect(held()).toBeNull();
  });

  it("while no key can be had, with nothing left to send with, and opens on the next good one", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await follow();
    answer = async () => {
      throw new Error("offline");
    };
    await moved(2);
    expect(told).toEqual(["suspend"]);
    expect(held()).toBe("no_key");
    await pass(60_000);
    // The reason is in the log, once and not for every try
    expect(log.mock.calls).toEqual([["Failed to get the next key for the call:", new Error("offline")]]);
    log.mockRestore();
    // 1, 2, 4, 8 seconds and then every 15
    expect(asked).toBeLessThanOrEqual(10);
    answer = async () => {};
    await pass(HOLD_RETRY_MAX_MS);
    expect(told.at(-1)).toBe(2);
    expect(held()).toBeNull();
  });

  it("when the key of an epoch the group is known to have reached does not come in time", async () => {
    await follow();
    let come = () => {};
    answer = () => new Promise((resolve) => (come = resolve));
    await moved(2);
    await pass(PATIENCE_MS - 1);
    expect(told).toEqual([]);
    await pass(1);
    expect(told).toEqual(["suspend"]);
    expect(held()).toBe("no_key");
    come();
    await pass(0);
    expect(told).toEqual(["suspend", 2]);
    expect(held()).toBeNull();
  });

  it("while the device comes no further than an epoch the group is known to have left", async () => {
    await follow();
    await tell({ type: "epoch", groupId: "g1", epoch: 3 });
    expect(told).toEqual(["suspend"]);
    expect(held()).toBe("no_key");
    epoch = 2;
    await pass(HOLD_RETRY_MIN_MS);
    expect(told).toEqual(["suspend", "suspend"]);
    epoch = 3;
    await pass(HOLD_RETRY_MAX_MS);
    expect(told.at(-1)).toBe(3);
    expect(held()).toBeNull();
  });

  it("not for a slow answer to a question that no newer epoch raised", async () => {
    await follow();
    let come = () => {};
    answer = () => new Promise((resolve) => (come = resolve));
    await tell({ type: "changed" });
    await pass(10 * PATIENCE_MS);
    expect(holds).toEqual([]);
    come();
    await pass(0);
    expect(holds).toEqual([]);
  });

  describe("while an older question is still open", () => {
    let comes: (() => void)[];
    beforeEach(async () => {
      await follow();
      comes = [];
      answer = () => new Promise((resolve) => comes.push(resolve));
    });

    it("in time also when the epoch is heard of meanwhile, and the older answer is not handed over", async () => {
      await tell({ type: "changed" });
      await moved(2);
      comes[0]();
      await pass(PATIENCE_MS);
      expect(told).toEqual(["suspend"]);
      comes[1]();
      await pass(0);
      expect(told).toEqual(["suspend", 2]);
      expect(held()).toBeNull();
    });

    it("and stays held when the older answer comes after it was closed, for as long as the newer one takes", async () => {
      await tell({ type: "removal" });
      await moved(2);
      await pass(PATIENCE_MS);
      expect(told).toEqual(["suspend"]);
      // The key of epoch 1, which the removed person has
      comes[0]();
      await pass(10 * 60_000);
      expect(told).toEqual(["suspend"]);
      expect(held()).toBe("no_key");
      comes[1]();
      await pass(0);
      expect(told).toEqual(["suspend", 2]);
      expect(held()).toBeNull();
    });

    it("and stays held when the answer crossed the word of a removal, which it shows in nothing", async () => {
      await moved(2);
      await pass(PATIENCE_MS);
      await tell({ type: "removal" });
      comes[0]();
      await pass(10 * 60_000);
      expect(new Set(told)).toEqual(new Set(["suspend"]));
      expect(held()).toBe("no_key");
      epoch = 3;
      comes[1]();
      await pass(0);
      expect(held()).toBeNull();
    });

    it("but an answer that closes it is taken at once", async () => {
      blocked = "owed_removal";
      await tell({ type: "changed" });
      await tell({ type: "removal" });
      comes[0]();
      await pass(0);
      expect(told).toEqual(["blocked 1"]);
      expect(held()).toBe("owed_removal");
    });
  });

  it("and stays held when it was closed while a good key was on its way in", async () => {
    await follow();
    let installed = () => {};
    connection.rekey.mockImplementationOnce(() => new Promise((resolve) => (installed = () => (told.push("late"), resolve(0)))));
    await moved(2);
    await pass(PATIENCE_MS);
    expect(held()).toBe("no_key");
    answer = () => new Promise(() => {});
    installed();
    await pass(60_000);
    expect(told).toEqual(["suspend", "late", "suspend"]);
    expect(held()).toBe("no_key");
  });

  describe("when a removal is heard while the call is being joined", () => {
    const never = () => new Promise<void>(() => {});

    it.each([
      ["a removal", () => tell({ type: "removal" })],
      ["a new epoch", () => moved(2)],
    ])("within the same time as in a call, though the answer never comes: %s", async (_what, hear) => {
      await follower.start();
      await hear();
      answer = never;
      follower.attach(connection);
      await pass(PATIENCE_MS - 1);
      expect(told).toEqual([]);
      await pass(1);
      expect(told).toEqual(["suspend"]);
      expect(held()).toBe("no_key");
    });

    it("counted from when it was heard: a join that takes longer opens with the microphone held", async () => {
      await follower.start();
      await tell({ type: "removal" });
      await pass(10 * PATIENCE_MS);
      answer = never;
      follower.attach(connection);
      await pass(0);
      expect(told).toEqual(["suspend"]);
      expect(held()).toBe("no_key");
    });

    it("and not at all once the key has answered it", async () => {
      await follower.start();
      await moved(2);
      follower.attach(connection);
      await pass(10 * PATIENCE_MS);
      expect(told).toEqual([2]);
      expect(holds).toEqual([]);
    });
  });

  it("for a device nothing vouches for with the people it is said to be of, and is over the moment they are removed", async () => {
    await follow();
    [blocked, unvouched] = ["uncertified_device", ["dave"]];
    await tell({ type: "changed" });
    expect([held(), people]).toEqual(["uncertified_device", ["dave"]]);
    unvouched = ["dave", "erin"];
    await tell({ type: "changed" });
    expect(people).toEqual(["dave", "erin"]);
    [blocked, unvouched, epoch] = [undefined, undefined, 2];
    // No time passes: the word of the removal is enough
    await tell({ type: "removal" });
    expect([held(), people]).toEqual([null, []]);
    expect(told.at(-1)).toBe(2);
  });
});

it("says that a removed device lingers and when it is gone, and holds nothing for it", async () => {
  await follow();
  lingering = true;
  await tell({ type: "removal" });
  await tell({ type: "changed" });
  expect(lingered).toEqual([true]);
  // Nothing is asked again by itself: the commit that takes it out is heard of
  await pass(10 * HOLD_RETRY_MAX_MS);
  expect(asked).toBe(3);
  lingering = undefined;
  await moved(2);
  expect(lingered).toEqual([true, false]);
  expect(holds).toEqual([]);
});

it("does and says nothing after it is stopped", async () => {
  await follow();
  let come = () => {};
  answer = () => new Promise((resolve) => (come = resolve));
  blocked = "owed_removal";
  await moved(2);
  follower.stop();
  come();
  await pass(60_000);
  follower.needed();
  expect(told).toEqual([]);
  expect(holds).toEqual([]);
  expect(asked).toBe(2);
});

it("rejects at the start when there is no first key", async () => {
  answer = async () => {
    throw new Error("not in the group");
  };
  await expect(follower.start()).rejects.toThrow("not in the group");
});
