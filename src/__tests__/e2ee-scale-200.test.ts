// @vitest-environment node
// The scale test of the server group: 200 members' devices in one group (the design scale is 100 members to a server; this is twice
// that), on the real OpenMLS module. They are added by commits of the size the route takes (at most MAX_ADDS_PER_COMMIT adds in one), a message
// reaches all of them, and then a device is removed by a commit: the commit and the welcomes stay under the sizes the routes accept,
// every remaining device moves to the new epoch, a message sent after it opens on all of them, and the removed device cannot open it.
import { describe, expect, it } from "vitest";
import { putFrames, readFrames, utf8, text } from "@/lib/e2ee/bytes";
import { COMMIT_MAX_BYTES, MAX_ADDS_PER_COMMIT, MAX_GROUP_DEVICES, MESSAGE_MAX_BYTES, WELCOME_MAX_BYTES } from "@/lib/e2ee-server/limits";
import { loadModule } from "./e2ee-browser-fakes";

const MEMBERS = 200;
const KIND = { application: 0, commit: 1, removed: 2 } as const;
const GROUP = utf8("scale-group");

describe("a group of 200 members", () => {
  it("adds them in commits the routes take, reaches them all, removes one, and the removed one reads nothing after", async () => {
    const Mls = await loadModule();
    const admin = new Mls();
    admin.init_identity(utf8("device-0"));
    admin.create_group(GROUP);

    // 199 more devices, each with a key package
    const devices: InstanceType<typeof Mls>[] = [admin];
    const packages: Uint8Array[] = [];
    for (let i = 1; i < MEMBERS; i++) {
      const device = new Mls();
      device.init_identity(utf8(`device-${i}`));
      packages.push(readFrames(device.key_packages(1, false))[1]);
      devices.push(device);
    }
    expect(MEMBERS - 1).toBeGreaterThan(MAX_ADDS_PER_COMMIT);
    expect(MEMBERS).toBeLessThanOrEqual(MAX_GROUP_DEVICES);

    // Added by commits of at most the size the commit route takes: MAX_ADDS_PER_COMMIT at a time
    let welcomed = 0;
    let largest = { commit: 0, welcome: 0 };
    const commits: Uint8Array[] = [];
    for (let from = 0; from < packages.length; from += MAX_ADDS_PER_COMMIT) {
      const batch = packages.slice(from, from + MAX_ADDS_PER_COMMIT);
      const [commit, welcome] = readFrames(admin.add_members(GROUP, putFrames(batch)));
      largest = { commit: Math.max(largest.commit, commit.length), welcome: Math.max(largest.welcome, welcome.length) };
      // the members already in the group take the commit in; the new ones join from the welcome
      admin.merge_pending(GROUP);
      for (const device of devices.slice(1, 1 + welcomed)) {
        expect(device.process(GROUP, commit)[0]).toBe(KIND.commit);
        device.merge_staged();
      }
      for (let i = 0; i < batch.length; i++) {
        const device = devices[1 + welcomed + i];
        expect(text(device.join(welcome))).toBe("scale-group");
      }
      welcomed += batch.length;
      commits.push(commit);
    }
    expect(welcomed).toBe(MEMBERS - 1);
    expect(largest.commit).toBeLessThanOrEqual(COMMIT_MAX_BYTES);
    expect(largest.welcome).toBeLessThanOrEqual(WELCOME_MAX_BYTES);
    expect(readFrames(admin.members(GROUP))).toHaveLength(MEMBERS);

    // One message reaches all 200
    const hello = admin.encrypt(GROUP, utf8("hello, all two hundred"));
    expect(hello.length).toBeLessThanOrEqual(MESSAGE_MAX_BYTES);
    for (const device of devices.slice(1)) {
      const opened = device.process(GROUP, hello);
      expect(opened[0]).toBe(KIND.application);
      expect(text(opened.subarray(1))).toBe("hello, all two hundred");
    }

    // A removal (a kick, a ban, a lost account): one commit, an update path for 199 leaves
    const going = 150;
    const gone = devices[going];
    const removal = readFrames(admin.remove_members(GROUP, putFrames([utf8(`device-${going}`)])))[0];
    admin.merge_pending(GROUP);
    expect(removal.length).toBeLessThanOrEqual(COMMIT_MAX_BYTES);
    for (const [i, device] of devices.entries()) {
      if (i === 0) continue;
      const kind = device.process(GROUP, removal)[0];
      device.merge_staged();
      expect(kind, `device ${i}`).toBe(i === going ? KIND.removed : KIND.commit);
    }
    expect(readFrames(admin.members(GROUP))).toHaveLength(MEMBERS - 1);
    const epoch = admin.epoch(GROUP);
    for (const [i, device] of devices.entries()) if (i !== going) expect(device.epoch(GROUP)).toBe(epoch);

    // After the removal commit, the others read a message, and the removed device cannot
    const after = admin.encrypt(GROUP, utf8("after the removal"));
    for (const [i, device] of devices.entries()) {
      if (i === 0 || i === going) continue;
      const opened = device.process(GROUP, after);
      expect(text(opened.subarray(1)), `device ${i}`).toBe("after the removal");
    }
    // (the commit that removed it holds a path secret that was never encrypted to its leaf: the new epoch's secrets are not its)
    expect(() => gone.process(GROUP, after)).toThrow();
  }, 600_000); // batches of MAX_ADDS_PER_COMMIT: every device processes every add commit, so the test takes longer than a batch of 100 did
});
