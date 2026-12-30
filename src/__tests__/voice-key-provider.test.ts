// The keys of an encrypted call, proved on the real thing: the key provider feeds a real room's E2EE manager, which talks to
// the installed (and patched) frame cryptor worker, run here in a context of its own for each device. Frames go through the
// worker's encrypt and decrypt transforms, reached in both ways a browser has: the encoded streams of Chromium and the script
// transform of Firefox and Safari. No media server, peer connection or microphone is used.
import { hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room, RoomEvent, setLogLevel } from "livekit-client";
import { RETIRE_AFTER_MS, SWITCH_AFTER_MS, VoiceKeyProvider, deriveSenderKey } from "@/lib/voice/key-provider";
import type { VoiceDevice, VoiceEpochKey } from "@/lib/voice/types";

const workerSource = readFileSync(path.resolve(__dirname, "../../node_modules/livekit-client/dist/livekit-client.e2ee.worker.mjs"), "utf8");

interface Frame {
  data: ArrayBuffer;
  timestamp: number;
  getMetadata(): { synchronizationSource: number; payloadType: number };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The installed worker script in a global scope of its own, behind the `Worker` face the library talks to. */
function startWorker() {
  const barriers: (() => void)[] = [];
  const bridge = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null,
    postMessage: (message: unknown) => scope.onmessage!({ data: message }),
    terminate: () => {},
  };
  const scope: Record<string, unknown> & { onmessage: ((event: { data: unknown }) => void) | null; onrtctransform?: (event: unknown) => void; self?: unknown } = {
    onmessage: null,
    // What makes the worker listen for a script transform
    RTCTransformEvent: class {},
    postMessage: (message: { kind: string; data: { participantIdentity?: string } }) => {
      if (message.kind === "enable" && message.data.participantIdentity === "barrier") barriers.shift()!();
      else bridge.onmessage?.({ data: message });
    },
    crypto,
    TextEncoder,
    TextDecoder,
    TransformStream,
    setTimeout,
    clearTimeout,
    console,
    Date,
  };
  scope.self = scope;
  vm.createContext(scope);
  vm.runInContext(`"use strict";\n${workerSource}`, scope);
  /** Resolves when the worker has dealt with every message before this one (it takes them in order). */
  const settle = () =>
    new Promise<void>((resolve) => {
      barriers.push(resolve);
      bridge.postMessage({ kind: "enable", data: { participantIdentity: "barrier", enabled: true, local: false } });
    });
  /** What a browser does with `new RTCRtpScriptTransform(worker, options)`: the worker is given the streams with the options. */
  const transform = (transformer: Record<string, unknown>) => scope.onrtctransform!({ transformer });
  return { bridge, settle, transform };
}

/** How the frames reach the worker. */
let way: "encoded streams" | "script transform" = "encoded streams";
let ssrc = 0;

/** One track through the worker: what goes in, and what of it comes out. */
function pipe(worker: ReturnType<typeof startWorker>, kind: "encode" | "decode", participantIdentity: string, encrypted?: boolean) {
  let input!: ReadableStreamDefaultController<Frame>;
  const out: Frame[] = [];
  const source = ++ssrc;
  let time = 0;
  const readable = new ReadableStream<Frame>({ start: (controller) => void (input = controller) });
  const writable = new WritableStream<Frame>({ write: (frame) => void out.push(frame) });
  const options = { participantIdentity, trackId: `${kind}-${source}`, hasPacketTrailer: false, encrypted };
  if (way === "script transform") worker.transform({ readable, writable, options: { kind, ...options } });
  else worker.bridge.postMessage({ kind, data: { ...options, readableStream: readable, writableStream: writable } });
  const frame = (bytes: Uint8Array, over: Partial<Frame> = {}): Frame => ({
    data: bytes.slice().buffer,
    timestamp: (time += 960),
    getMetadata: () => ({ synchronizationSource: source, payloadType: 111 }),
    ...over,
  });
  /** The frame that came out for this one, or null when the worker dropped it. */
  return async (bytes: Uint8Array, over?: Partial<Frame>): Promise<Uint8Array | null> => {
    await worker.settle();
    const before = out.length;
    input.enqueue(frame(bytes, over));
    // An empty frame passes untouched either way, so its arrival says the one before has been dealt with
    input.enqueue(frame(new Uint8Array()));
    while (out.length === before || out[out.length - 1].data.byteLength !== 0) await turn();
    return out.length - before > 1 ? new Uint8Array(out[before].data) : null;
  };
}

// The library's running commentary, and its warnings for every frame these tests expect it to drop
setLogLevel("silent");

const rooms: VoiceKeyProvider[] = [];

/** A person's device in a room: the provider, a real room's E2EE manager and a worker, with local encryption switched on. */
async function device(userId: string, deviceId = "phone") {
  const provider = new VoiceKeyProvider({ userId, deviceId });
  rooms.push(provider);
  const join = async () => {
    const worker = startWorker();
    const room = new Room({ encryption: { keyProvider: provider, worker: worker.bridge as unknown as Worker } });
    await room.setE2EEEnabled(true);
    await worker.settle();
    return { worker, room };
  };
  return { provider, join, ...(await join()) };
}

const who = (userId: string, deviceId = "phone"): VoiceDevice => ({ userId, deviceId });

async function epochKey(epoch: number, devices: VoiceDevice[], groupId = "g1"): Promise<VoiceEpochKey> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${groupId}/${epoch}`));
  const key = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveBits"]);
  return { groupId, epoch, key, devices };
}

const speech = new Uint8Array([0x78, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
/** The place in the ring is the last byte of an encrypted frame. */
const place = (frame: Uint8Array) => frame[frame.length - 1];

async function pass(ms: number, ...providers: VoiceKeyProvider[]) {
  await vi.advanceTimersByTimeAsync(ms);
  for (const provider of providers) await provider.settled();
}

describe.each(["encoded streams", "script transform"] as const)("the keys of an encrypted call, through %s", (theWay) => {
  beforeEach(() => {
    way = theWay;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // What makes this browser one that can encrypt frames, as far as the library looks
    vi.stubGlobal("RTCRtpSender", class {
      createEncodedStreams() {}
    });
  });

  afterEach(() => {
    for (const provider of rooms.splice(0)) provider.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("derivation", () => {
    // HKDF-SHA256(epoch bytes 00..1f, salt "thecord-voice-sender-v1", userId || 0 || deviceId), computed with node:crypto
    const vectors = [
      ["alice", "phone", "4fe73d9f7aee13a7fd2e9b1fe9c081db8dcf9bfdd065ba414de66655c16ced77"],
      ["alice", "laptop", "5edef8a241d5b42bb137c1c1c46cdc44069b5973ca99a7f27bdba9a2f7060d58"],
      ["bob", "phone", "c06f3a01efb7c7a53995fef098d552ce681af82a7b6ae9a419012d909bd27a48"],
    ];

    it.each(vectors)("gives %s on their %s the key of the vector", async (userId, deviceId, expected) => {
      const epoch = await crypto.subtle.importKey("raw", Uint8Array.from({ length: 32 }, (_, i) => i), "HKDF", false, ["deriveBits"]);
      const material = await deriveSenderKey(epoch, { userId, deviceId });
      expect(material.algorithm.name).toBe("HKDF");
      expect(material.extractable).toBe(false);

      // The bytes cannot be read back, so both are used once more the same way
      const probe = new TextEncoder().encode("probe");
      const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: probe, info: probe }, material, 256);
      expect(Buffer.from(bits).toString("hex")).toBe(Buffer.from(hkdfSync("sha256", Buffer.from(expected, "hex"), probe, probe, 32)).toString("hex"));
    });
  });

  it("keeps sender and receiver together through twenty epochs, round the ring of sixteen, and after a reconnect", async () => {
    const alice = await device("alice");
    const bob = await device("bob");
    const devices = [who("alice"), who("bob")];
    await alice.provider.setPeer("bob", "phone");
    await bob.provider.setPeer("alice", "phone");
    const send = pipe(alice.worker, "encode", "alice");
    const hear = pipe(bob.worker, "decode", "alice", true);

    for (let epoch = 0; epoch < 20; epoch++) {
      const key = await epochKey(epoch, devices);
      await alice.provider.setEpoch(key);
      await bob.provider.setEpoch(key);

      let late: Uint8Array | null = null;
      let later: Uint8Array | null = null;
      if (epoch > 0) {
        // Until the switch the sender is on the old key, and it is still heard
        late = await send(speech);
        expect(place(late!)).toBe((epoch - 1) % 16);
        later = await send(speech);
        expect(await hear(late!)).toEqual(speech);
        await pass(SWITCH_AFTER_MS, alice.provider, bob.provider);
      }

      const sent = (await send(speech))!;
      expect(place(sent)).toBe(epoch % 16);
      expect(sent.subarray(1, speech.length)).not.toEqual(speech.subarray(1));
      expect(await hear(sent)).toEqual(speech);
      expect(alice.provider.getLatestManuallySetKeyIndex()).toBe(epoch % 16);

      if (late) {
        await pass(RETIRE_AFTER_MS - SWITCH_AFTER_MS, alice.provider, bob.provider);
        // The place of the epoch before now holds a key nobody has
        expect(await hear(later!)).toBeNull();
        expect(await hear((await send(speech))!)).toEqual(speech);
      }
    }

    // The last key the library saw set was the one written over bob's old place, which is not where alice sends from
    const again = await alice.join();
    again.room.emit(RoomEvent.SignalConnected);
    const resend = pipe(again.worker, "encode", "alice");
    const after = (await resend(speech))!;
    expect(place(after)).toBe(19 % 16);
    expect(await hear(after)).toEqual(speech);

    // A reconnect while the switch is still to come: bob's key is newer than alice's own
    const key = await epochKey(20, devices);
    await alice.provider.setEpoch(key);
    await bob.provider.setEpoch(key);
    const third = await alice.join();
    third.room.emit(RoomEvent.SignalConnected);
    const sendThird = pipe(third.worker, "encode", "alice");
    expect(place((await sendThird(speech))!)).toBe(19 % 16);
    await pass(SWITCH_AFTER_MS, alice.provider, bob.provider);
    const switched = (await sendThird(speech))!;
    expect(place(switched)).toBe(20 % 16);
    expect(await hear(switched)).toEqual(speech);
  });

  it("writes over a removed device's old key, so what it sends with it is no longer heard", async () => {
    const carol = await device("carol");
    const bob = await device("bob");
    await bob.provider.setPeer("carol", "phone");
    const send = pipe(carol.worker, "encode", "carol");
    const hear = pipe(bob.worker, "decode", "carol", true);
    const first = await epochKey(1, [who("bob"), who("carol")]);
    await carol.provider.setEpoch(first);
    await bob.provider.setEpoch(first);
    expect(await hear((await send(speech))!)).toEqual(speech);

    // Carol is removed and goes on sending, with the media server's help
    await bob.provider.setEpoch(await epochKey(2, [who("bob")]));
    expect(await hear((await send(speech))!)).toEqual(speech);
    await pass(RETIRE_AFTER_MS, bob.provider);
    expect(await hear((await send(speech))!)).toBeNull();
  });

  it("sends nothing a removed device can open from the moment the group is without it, and keeps the overlap when nobody left", async () => {
    const [alice, bob, carol] = [await device("alice"), await device("bob"), await device("carol")];
    for (const each of [bob, carol]) await each.provider.setPeer("alice", "phone");
    const send = pipe(alice.worker, "encode", "alice");
    const listen = pipe(carol.worker, "decode", "alice", true);
    const hear = pipe(bob.worker, "decode", "alice", true);
    const first = await epochKey(1, [who("alice"), who("bob"), who("carol")]);
    for (const each of [alice, bob, carol]) await each.provider.setEpoch(first);
    expect(await listen((await send(speech))!)).toEqual(speech);

    // Carol is out of the group and still connected, with the media server's help
    const second = await epochKey(2, [who("alice"), who("bob")]);
    await bob.provider.setEpoch(second);
    await alice.provider.setEpoch(second);
    for (const wait of [0, SWITCH_AFTER_MS, RETIRE_AFTER_MS]) {
      await pass(wait, alice.provider, bob.provider);
      const sent = (await send(speech))!;
      expect(place(sent)).toBe(2);
      expect(await listen(sent)).toBeNull();
      expect(await hear(sent)).toEqual(speech);
    }

    // Somebody came and nobody left: the others get their second to install the new key
    await alice.provider.setEpoch(await epochKey(3, [who("alice"), who("bob"), who("dave")]));
    expect(place((await send(speech))!)).toBe(2);
    await pass(SWITCH_AFTER_MS, alice.provider);
    expect(place((await send(speech))!)).toBe(3);
  });

  it("goes over at once when a removed device that lingered in the group is taken out", async () => {
    const [alice, carol] = [await device("alice"), await device("carol")];
    await carol.provider.setPeer("alice", "phone");
    const send = pipe(alice.worker, "encode", "alice");
    const listen = pipe(carol.worker, "decode", "alice", true);
    const first = await epochKey(1, [who("alice"), who("carol")]);
    await alice.provider.setEpoch(first);
    await carol.provider.setEpoch(first);
    // Carol's device is revoked: the call goes on, and until the commit she could still open it
    await alice.provider.setEpoch({ ...first, devices: [who("alice")], lingering: true });
    expect(await listen((await send(speech))!)).toEqual(speech);
    await alice.provider.setEpoch(await epochKey(2, [who("alice")]));
    const sent = (await send(speech))!;
    expect(place(sent)).toBe(2);
    expect(await listen(sent)).toBeNull();
  });

  it("has nothing to send with while its key is blocked or not good any more, and starts on the new epoch when it is", async () => {
    const [alice, carol] = [await device("alice"), await device("carol")];
    await carol.provider.setPeer("alice", "phone");
    const both = [who("alice"), who("carol")];
    const send = pipe(alice.worker, "encode", "alice");
    const listen = pipe(carol.worker, "decode", "alice", true);
    const first = await epochKey(1, both);
    await alice.provider.setEpoch(first);
    await carol.provider.setEpoch(first);

    // Carol is owed a removal: a microphone that opens all the same is heard by nobody, her included
    await alice.provider.setEpoch({ ...first, blocked: "owed_removal" });
    expect(await listen((await send(speech))!)).toBeNull();
    // The block is lifted in the same epoch
    await alice.provider.setEpoch(first);
    expect(await listen((await send(speech))!)).toEqual(speech);
    // No key could be had
    await alice.provider.suspend();
    expect(await listen((await send(speech))!)).toBeNull();
    await alice.provider.setEpoch({ ...first, blocked: "owed_removal" });

    // She is out: not even the first frame after the block is one she can open
    await alice.provider.setEpoch(await epochKey(2, [who("alice")]));
    const sent = (await send(speech))!;
    expect(place(sent)).toBe(2);
    expect(await listen(sent)).toBeNull();
    await pass(SWITCH_AFTER_MS, alice.provider);
    expect(place((await send(speech))!)).toBe(2);
  });

  it("forgets a switch that was still to come when the key is blocked", async () => {
    const [alice, carol] = [await device("alice"), await device("carol")];
    await carol.provider.setPeer("alice", "phone");
    const both = [who("alice"), who("carol")];
    const send = pipe(alice.worker, "encode", "alice");
    const listen = pipe(carol.worker, "decode", "alice", true);
    await alice.provider.setEpoch(await epochKey(1, both));
    const second = await epochKey(2, both);
    await carol.provider.setEpoch(second);
    await alice.provider.setEpoch(second);
    await alice.provider.setEpoch({ ...second, blocked: "uncertified_device" });
    await pass(SWITCH_AFTER_MS, alice.provider);
    expect(await listen((await send(speech))!)).toBeNull();
  });

  it("does not go on with the old epoch's key when it is listed only later in the new one", async () => {
    const [alice, bob, carol] = [await device("alice"), await device("bob"), await device("carol")];
    for (const each of [bob, carol]) await each.provider.setPeer("alice", "phone");
    const send = pipe(alice.worker, "encode", "alice");
    const listen = pipe(carol.worker, "decode", "alice", true);
    const hear = pipe(bob.worker, "decode", "alice", true);
    const first = await epochKey(1, [who("alice"), who("bob"), who("carol")]);
    for (const each of [alice, bob, carol]) await each.provider.setEpoch(first);

    await alice.provider.setEpoch(await epochKey(2, [who("bob")]));
    expect(await listen((await send(speech))!)).toBeNull();
    const listed = await epochKey(2, [who("alice"), who("bob")]);
    await alice.provider.setEpoch(listed);
    await bob.provider.setEpoch(listed);
    const sent = (await send(speech))!;
    expect(place(sent)).toBe(2);
    expect(await listen(sent)).toBeNull();
    expect(await hear(sent)).toEqual(speech);
  });

  it("writes over it at once when the new epoch takes the same place: sixteen epochs on, or a group started again", async () => {
    for (const next of [{ epoch: 17, groupId: "g1" }, { epoch: 1, groupId: "g2" }]) {
      const carol = await device("carol");
      const bob = await device("bob");
      await bob.provider.setPeer("carol", "phone");
      const send = pipe(carol.worker, "encode", "carol");
      const hear = pipe(bob.worker, "decode", "carol", true);
      const first = await epochKey(1, [who("bob"), who("carol")]);
      await carol.provider.setEpoch(first);
      await bob.provider.setEpoch(first);
      expect(await hear((await send(speech))!)).toEqual(speech);

      await bob.provider.setEpoch(await epochKey(next.epoch, [who("bob")], next.groupId));
      expect(await hear((await send(speech))!), next.groupId).toBeNull();
    }
  });

  it("makes a key only for the device a person is on and the group certifies", async () => {
    const alice = await device("alice", "laptop");
    const bob = await device("bob");
    const send = pipe(alice.worker, "encode", "alice");
    const hear = pipe(bob.worker, "decode", "alice", true);
    const key = await epochKey(3, [who("alice", "laptop"), who("bob")]);
    await alice.provider.setEpoch(key);
    await bob.provider.setEpoch(key);
    const sent = (await send(speech))!;

    // Nobody has said which device alice is on, then it is one the group does not have, then the right one
    expect(await hear(sent)).toBeNull();
    await bob.provider.setPeer("alice", "stranger");
    expect(await hear(sent)).toBeNull();
    await bob.provider.setPeer("alice", "laptop");
    expect(await hear(sent)).toEqual(speech);
    // The media server changes its story: the key is taken back
    await bob.provider.setPeer("alice", "stranger");
    expect(await hear(sent)).toBeNull();
  });

  it("ignores an epoch older than the one it has, and a participant with this device's own name", async () => {
    const alice = await device("alice");
    const send = pipe(alice.worker, "encode", "alice");
    const devices = [who("alice"), who("alice", "other")];
    await alice.provider.setEpoch(await epochKey(5, devices));
    const sent = (await send(speech))!;
    await alice.provider.setEpoch(await epochKey(4, devices));
    await alice.provider.setPeer("alice", "other");
    await pass(RETIRE_AFTER_MS, alice.provider);
    const later = (await send(speech))!;
    expect(place(later)).toBe(5);
    const bob = await device("bob");
    await bob.provider.setPeer("alice", "phone");
    await bob.provider.setEpoch(await epochKey(5, devices));
    const hear = pipe(bob.worker, "decode", "alice", true);
    expect(await hear(sent)).toEqual(speech);
    expect(await hear(later)).toEqual(speech);
  });

  describe("the patched worker", () => {
    it("drops what arrives on a track the server calls unencrypted", async () => {
      const bob = await device("bob");
      await bob.provider.setPeer("alice", "phone");
      await bob.provider.setEpoch(await epochKey(1, [who("alice"), who("bob")]));
      const hear = pipe(bob.worker, "decode", "alice", false);
      expect(await hear(speech)).toBeNull();
    });

    it("drops an unencrypted frame on a track that is called encrypted", async () => {
      const bob = await device("bob");
      await bob.provider.setPeer("alice", "phone");
      // Epoch 15, so the last byte of the frame names a place where bob holds a key of alice's
      await bob.provider.setEpoch(await epochKey(15, [who("alice"), who("bob")]));
      const hear = pipe(bob.worker, "decode", "alice", true);
      expect(await hear(speech)).toBeNull();
    });

    it("sends nothing while local encryption is off, though it holds a key", async () => {
      const alice = await device("alice");
      await alice.provider.setEpoch(await epochKey(1, [who("alice")]));
      const send = pipe(alice.worker, "encode", "alice");
      expect(await send(speech)).not.toBeNull();
      await alice.room.setE2EEEnabled(false);
      expect(await send(speech)).toBeNull();
    });

    /** Alice and Bob on one key, what she sends and what he hears. */
    async function pair() {
      const [alice, bob] = [await device("alice"), await device("bob")];
      await bob.provider.setPeer("alice", "phone");
      const key = await epochKey(1, [who("alice"), who("bob")]);
      await alice.provider.setEpoch(key);
      await bob.provider.setEpoch(key);
      return { bob, send: pipe(alice.worker, "encode", "alice"), hear: pipe(bob.worker, "decode", "alice", true) };
    }

    it("plays a frame once, on whatever track the media server brings it back", async () => {
      const { bob, send, hear } = await pair();
      const sent = (await send(speech))!;
      expect(await hear(sent)).toEqual(speech);
      expect(await hear(sent)).toBeNull();
      expect(await pipe(bob.worker, "decode", "alice", true)(sent)).toBeNull();
      expect(await hear((await send(speech))!)).toEqual(speech);
    });

    it("plays what is lost in part or comes out of order, and nothing older than ten seconds", async () => {
      const { send, hear } = await pair();
      const frames: Uint8Array[] = [];
      for (let i = 0; i < 520; i++) frames.push((await send(speech, { timestamp: i * 960 }))!);
      // 0 and 1 are held back, 2 to 9 come in pairs the wrong way round, half of the rest is lost
      for (const i of [3, 2, 5, 4, 7, 6, 9, 8]) expect(await hear(frames[i]), String(i)).toEqual(speech);
      expect(await hear(frames[1])).toEqual(speech);
      for (let i = 10; i < 520; i += 2) expect(await hear(frames[i]), String(i)).toEqual(speech);
      // The newest is number 518, so the ten seconds begin after number 18
      expect(await hear(frames[21])).toEqual(speech);
      expect(await hear(frames[0])).toBeNull();
      expect(await hear(frames[17])).toBeNull();
    });

    it("hears a sender whose timestamps go round, and one who was silent for hours", async () => {
      const { send, hear } = await pair();
      const at = async (timestamp: number) => hear((await send(speech, { timestamp }))!);
      expect(await at(2 ** 32 - 960)).toEqual(speech);
      expect(await at(0)).toEqual(speech);
      expect(await at(960)).toEqual(speech);
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 13 * 60 * 60_000);
      // Thirteen hours of 48 kHz on: more than half way round, which looks like the past
      expect(await at((960 + 13 * 60 * 60 * 48_000) % 2 ** 32)).toEqual(speech);
      vi.mocked(Date.now).mockRestore();
    });

    it("cannot tell a frame of an earlier connection in the same epoch from a new one (a known limit)", async () => {
      const { bob, send } = await pair();
      const recorded = (await send(speech))!;
      const again = await bob.join();
      again.room.emit(RoomEvent.SignalConnected);
      expect(await pipe(again.worker, "decode", "alice", true)(recorded)).toEqual(speech);
    });

    it("does not send a frame without a timestamp, which would share its nonce with every other", async () => {
      const { send } = await pair();
      for (const timestamp of [undefined, Number.NaN]) expect(await send(speech, { timestamp: timestamp as number })).toBeNull();
      expect(await send(speech, { timestamp: 0 })).not.toBeNull();
    });

    // Firefox does not hold Opus to one rate: a silence came out as 3 bytes and speech as about 120, which the media server can tell apart
    it("sends frames of one size, whatever the size of the sound in them, and plays them as they were", async () => {
      const { send, hear } = await pair();
      const sizes = new Set<number>();
      for (const length of [2, 3, 16, 103, 120, 121, 200]) {
        const sound = Uint8Array.from({ length }, (_, i) => (i === 0 ? 0x78 : (i * 7) % 256));
        const sent = (await send(sound))!;
        sizes.add(sent.length);
        // The byte that says how the sound was coded stays as it was: the media server and the listener's browser read it
        expect(sent[0]).toBe(0x78);
        expect(await hear(sent), `${length} bytes`).toEqual(sound);
      }
      expect([...sizes]).toHaveLength(1);
    });

    it("sends a frame that is larger than that whole, in the next size up", async () => {
      const { send, hear } = await pair();
      const large = Uint8Array.from({ length: 1_000 }, (_, i) => (i === 0 ? 0x78 : i % 251));
      const [usual, sent] = [(await send(speech))!, (await send(large))!];
      expect(sent.length).toBeGreaterThan(usual.length);
      expect(sent.length).toBe((await send(large.slice(0, 999)))!.length);
      expect(await hear(sent)).toEqual(large);
    });

    it("sends nothing before it has a key", async () => {
      const alice = await device("alice");
      const send = pipe(alice.worker, "encode", "alice");
      expect(await send(speech)).toBeNull();
    });
  });
});
