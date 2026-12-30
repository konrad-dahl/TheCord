// @vitest-environment node
// The MLS exporter (RFC 9420, section 8.5) as the wasm module gives it. Voice takes the key of an epoch from it,
// K_epoch = MLS-Exporter("thecord-voice-v1", channelId, 32): the members of an epoch agree on it, every commit changes it,
// and a device that was taken out of the group does not get the new one.
import { describe, expect, it } from "vitest";
import { putFrames, readFrames, utf8 } from "@/lib/e2ee/bytes";
import { loadModule } from "./e2ee-browser-fakes";

const GROUP = utf8("group-voice");
const LABEL = "thecord-voice-v1";
const KIND_COMMIT = 1;
const KIND_REMOVED = 2;

type Device = InstanceType<Awaited<ReturnType<typeof loadModule>>>;

const voiceKey = (device: Device, channelId = "channel-1") => Buffer.from(device.export_secret(GROUP, LABEL, utf8(channelId), 32)).toString("hex");

async function newDevice(name: string): Promise<Device> {
  const Mls = await loadModule();
  const made = new Mls();
  made.init_identity(utf8(name));
  return made;
}

/** Takes in a commit of somebody else, and answers its kind. */
function take(member: Device, commit: Uint8Array): number {
  const kind = member.process(GROUP, commit)[0];
  member.merge_staged();
  return kind;
}

/** `by` adds `joiner`; the others take the commit in. */
function add(by: Device, joiner: Device, others: Device[] = []) {
  const [commit, welcome] = readFrames(by.add_members(GROUP, putFrames([readFrames(joiner.key_packages(1, false))[1]])));
  by.merge_pending(GROUP);
  for (const other of others) expect(take(other, commit)).toBe(KIND_COMMIT);
  joiner.join(welcome);
}

async function pair() {
  const a = await newDevice("device-a");
  const b = await newDevice("device-b");
  a.create_group(GROUP);
  add(a, b);
  return { a, b };
}

describe("the MLS exporter of the wasm module", () => {
  it("gives two members of an epoch the same 32 bytes, and other bytes for another channel or label", async () => {
    const { a, b } = await pair();
    expect(voiceKey(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(voiceKey(b)).toBe(voiceKey(a));
    expect(voiceKey(b, "channel-2")).toBe(voiceKey(a, "channel-2"));
    expect(voiceKey(a, "channel-2")).not.toBe(voiceKey(a));
    expect(a.export_secret(GROUP, "another-label", utf8("channel-1"), 32)).not.toEqual(a.export_secret(GROUP, LABEL, utf8("channel-1"), 32));
  });

  it("gives the same bytes from a restored state", async () => {
    const { a } = await pair();
    const Mls = await loadModule();
    expect(voiceKey(new Mls(a.export_state()))).toBe(voiceKey(a));
  });

  it("changes when a device is added", async () => {
    const { a, b } = await pair();
    const before = voiceKey(a);
    const c = await newDevice("device-c");
    add(a, c, [b]);
    expect(voiceKey(a)).not.toBe(before);
    expect(voiceKey(b)).toBe(voiceKey(a));
    expect(voiceKey(c)).toBe(voiceKey(a));
  });

  it("changes when a member renews its keys, once the commit is applied", async () => {
    const { a, b } = await pair();
    const before = voiceKey(a);
    const commit = readFrames(b.commit(GROUP))[0];
    // Neither a commit that waits for the server nor one that is only staged moves the epoch
    expect(voiceKey(b)).toBe(before);
    a.process(GROUP, commit);
    expect(voiceKey(a)).toBe(before);
    a.merge_staged();
    b.merge_pending(GROUP);
    expect(voiceKey(a)).not.toBe(before);
    expect(voiceKey(b)).toBe(voiceKey(a));
  });

  it("changes when a device is removed, and the removed one does not get the new bytes", async () => {
    const { a, b } = await pair();
    const c = await newDevice("device-c");
    add(a, c, [b]);
    const before = voiceKey(a);
    const commit = readFrames(a.remove_members(GROUP, putFrames([utf8("device-c")])))[0];
    a.merge_pending(GROUP);
    expect(take(b, commit)).toBe(KIND_COMMIT);
    expect(voiceKey(a)).not.toBe(before);
    expect(voiceKey(b)).toBe(voiceKey(a));
    // Until it reads the commit, the removed device still holds the old epoch and nothing more
    expect(voiceKey(c)).toBe(before);
    expect(take(c, commit)).toBe(KIND_REMOVED);
    expect(() => voiceKey(c)).toThrow();
  });
});
