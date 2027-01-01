// What the encrypted server's page hands its calls (`sealed.voice`, EncryptedServerWorkspace): whether this device may be in one, the
// key of the group it is in, and a word whenever the key may have changed. The shared workspace, the person's stream and the device are
// stand-ins; the device's own work is in e2ee-voice-keys.test.ts and the call's in voice-ui.test.tsx.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SealedServer } from "@/components/chat/sealed";
import type { DirectSignal } from "@/components/direct/DirectProvider";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { E2eeClient } from "@/lib/e2ee/client";
import type { VoiceKeySignal } from "@/lib/voice/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = vi.hoisted(() => ({
  sealed: null as unknown as SealedServer,
  listeners: new Set<(signal: DirectSignal) => void>(),
  phase: { kind: "starting" } as { kind: string; client?: unknown },
}));
const router = vi.hoisted(() => ({ push: () => {}, replace: () => {}, refresh: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/chat/ServerWorkspace", () => ({
  default: ({ sealed }: { sealed: SealedServer }) => {
    page.sealed = sealed;
    return null;
  },
}));
const direct = vi.hoisted(() => ({
  subscribe: (listener: (signal: DirectSignal) => void) => {
    page.listeners.add(listener);
    return () => void page.listeners.delete(listener);
  },
}));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => direct }));
vi.mock("@/components/e2ee/E2eeProvider", () => ({ useE2ee: () => page.phase }));
vi.mock("@/components/e2ee/IdentitySetup", () => ({ default: () => null }));

import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";

/** The device: which group the server has, whether this device is in it, and how long things take. */
let group: { groupId: string | null; joined: boolean };
let voiceKey: ReturnType<typeof vi.fn>;
let receive: ReturnType<typeof vi.fn>;
let state: string;

const device = () =>
  ({
    deviceId: "phone",
    get state() {
      return state;
    },
    voiceKey,
    forgetKeys: async () => {},
    waitingEnrolments: async () => [],
    applyRemovals: async () => ({ epoch: 1, removed: [] }),
    requestJoinServer: async () => [],
    deliver: async () => true,
    dm: { syncDevices: async () => ({ added: [] }), receiveMarkers: async () => ({ markers: {} }), deliverMarkers: async () => false },
    names: { receiveKeys: async () => ({ versions: [] }), hasKey: async () => false, wasSealed: async () => false },
    builds: { publish: async () => {}, warnings: async () => [] },
    people: { inside: async () => ({ people: [], held: false }), waiting: async () => [] },
    channels: { open: async () => ({ ...group, restarted: [], admitted: false }), replaced: async () => false, admit: async () => ({ added: [] }), receive },
  }) as unknown as E2eeClient;

let root: Root;
const me = { id: "me", name: "Mona", avatarId: null };
const draw = (serverSays: Record<string, unknown> = {}) =>
  act(async () =>
    root.render(
      <I18nProvider lang="en">
        <EncryptedServerWorkspace
          serverId="s1"
          header={null}
          initialChannels={[]}
          channelId={null}
          currentMember={{ id: "m1", role: "GUEST", user: me }}
          isRestricted={false}
          initialMembers={[me]}
          initialUnread={{}}
          {...serverSays}
        />
      </I18nProvider>,
    ),
  );
const open = async () => {
  page.phase = { kind: "open", client: device() };
  await draw();
};
const stream = (signal: DirectSignal) => act(async () => [...page.listeners].forEach((listener) => listener(signal)));
const voice = () => page.sealed.voice;

beforeEach(() => {
  page.listeners.clear();
  page.phase = { kind: "starting" };
  group = { groupId: "g1", joined: true };
  state = "ready";
  voiceKey = vi.fn(async (groupId: string) => ({ groupId, epoch: 4, key: {}, devices: [] }));
  receive = vi.fn(async () => ({ channels: [], changes: 0, rejected: 0 }));
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it.each([{}, { voiceE2ee: false }, { voiceAvailable: true, voiceE2ee: undefined }])("hands the calls their keys whatever the page data says: %o", async (serverSays) => {
  page.phase = { kind: "open", client: device() };
  await draw(serverSays);
  expect(await voice().enter()).toEqual({ self: { userId: "me", deviceId: "phone" } });
  expect(await voice().key("lounge")).toMatchObject({ groupId: "g1", epoch: 4 });
});

describe("whether this device may be in a call", () => {
  it("is this device once it is in the server's group, and is waited for until the page knows", async () => {
    await draw();
    const entered = vi.fn();
    void voice().enter().then(entered);
    await act(async () => {});
    expect(entered).not.toHaveBeenCalled();
    await open();
    expect(entered).toHaveBeenCalledExactlyOnceWith({ self: { userId: "me", deviceId: "phone" } });
  });

  it.each([
    ["has no identity yet", () => void (state = "setup"), "needsDevice"],
    ["is not in the group yet", () => void (group = { groupId: "g1", joined: false }), "notInGroup"],
    ["finds no group", () => void (group = { groupId: null, joined: false }), "notInGroup"],
  ])("is refused with a reason when it %s", async (_when, make, refused) => {
    make();
    await open();
    expect(await voice().enter()).toEqual({ refused });
    await expect(voice().key("lounge")).rejects.toThrow("not in the server's group");
    expect(voiceKey).not.toHaveBeenCalled();
  });

  it("is refused in a browser that cannot open the device", async () => {
    page.phase = { kind: "failed" };
    await draw();
    expect(await voice().enter()).toEqual({ refused: "needsDevice" });
  });
});

describe("the key", () => {
  it("is had by a call that was joined before the page had opened the device: it keeps what it was given then", async () => {
    await draw();
    const early = voice();
    const entered = early.enter();
    await open();
    expect(await entered).toEqual({ self: { userId: "me", deviceId: "phone" } });
    expect(await early.key("lounge")).toMatchObject({ groupId: "g1", epoch: 4 });
  });

  it("is asked of the device for the group the page reads", async () => {
    await open();
    expect(await voice().key("lounge")).toMatchObject({ groupId: "g1", epoch: 4 });
    expect(voiceKey).toHaveBeenCalledExactlyOnceWith("g1", "lounge", "s1");
  });

  it("is not made while the chat is in the middle of reading the group, which would lose what it takes in", async () => {
    await open();
    let read = () => {};
    receive.mockImplementationOnce(() => new Promise((resolve) => (read = () => resolve({ channels: [], changes: 0, rejected: 0 }))));
    await stream({ type: "e2ee.message", groupId: "g1", seq: 9, epoch: 4, ciphertext: "", createdAt: "" });
    const key = voice().key("lounge");
    await act(async () => {});
    expect(voiceKey).not.toHaveBeenCalled();
    await act(async () => read());
    await key;
    expect(voiceKey).toHaveBeenCalledTimes(1);
  });

  it("of a group that was restarted meanwhile is no key, and the one that takes its place is", async () => {
    await open();
    const told = vi.fn();
    voice().subscribe(told);
    let answer = () => {};
    voiceKey.mockImplementationOnce((groupId: string) => new Promise((resolve) => (answer = () => resolve({ groupId, epoch: 9, key: {}, devices: [] }))));
    const late = voice().key("lounge");
    late.catch(() => {});
    await act(async () => {});
    group = { groupId: "g2", joined: true };
    await stream({ type: "e2ee.group.restarted", serverId: "s1" });
    await act(async () => answer());
    await expect(late).rejects.toThrow("restarted");
    expect(told).toHaveBeenCalledWith({ type: "changed" });
    expect(await voice().key("lounge")).toMatchObject({ groupId: "g2" });
  });
});

describe("a word to the call", () => {
  let told: VoiceKeySignal[];
  beforeEach(async () => {
    await open();
    told = [];
    voice().subscribe((signal) => told.push(signal));
  });

  it.each<[string, DirectSignal, VoiceKeySignal]>([
    ["a commit", { type: "e2ee.epoch", groupId: "g1", epoch: 5 }, { type: "epoch", groupId: "g1", epoch: 5 }],
    ["a message of a newer epoch", { type: "e2ee.message", groupId: "g1", seq: 1, epoch: 6, ciphertext: "", createdAt: "" }, { type: "epoch", groupId: "g1", epoch: 6 }],
    ["a removal that is owed", { type: "e2ee.removal", groupId: "g1" }, { type: "removal" }],
    ["the stream coming back", { type: "connected" }, { type: "changed" }],
    ["a changed key log", { type: "e2ee.keys.changed", userId: "bob" }, { type: "changed" }],
    ["this person's device being added", { type: "e2ee.join.admitted", serverId: "s1" }, { type: "changed" }],
  ])("comes with %s", async (_what, signal, expected) => {
    await stream(signal);
    expect(told).toEqual([expected]);
  });

  it("does not come with what is another group's or another server's, or after the call has stopped listening", async () => {
    await stream({ type: "e2ee.epoch", groupId: "other", epoch: 5 });
    await stream({ type: "e2ee.removal", groupId: "other" });
    await stream({ type: "e2ee.message", groupId: "other", seq: 1, epoch: 6, ciphertext: "", createdAt: "" });
    await stream({ type: "e2ee.join.admitted", serverId: "s2" });
    await stream({ type: "e2ee.group.restarted", serverId: "s2" });
    expect(told).toEqual([]);
    const later = vi.fn();
    voice().subscribe(later)();
    await stream({ type: "e2ee.epoch", groupId: "g1", epoch: 5 });
    expect(later).not.toHaveBeenCalled();
  });
});
