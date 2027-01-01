// A removal, a refusal and a call on the page of an encrypted server, with a device that writes down what it is asked. What the real
// device does with it is in e2ee-hostile-admission.test.ts.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SealedServer } from "@/components/chat/sealed";
import type { DirectSignal } from "@/components/direct/DirectProvider";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import type { E2eeClient } from "@/lib/e2ee/client";
import { removalTeller } from "@/lib/removal-word";
import { KeyFollower } from "@/lib/voice/key-follower";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = vi.hoisted(() => ({
  sealed: null as unknown as SealedServer,
  putOut: null as unknown as (userId: string) => void,
  listeners: new Set<(signal: DirectSignal) => void>(),
  phase: { kind: "starting" } as { kind: string; client?: unknown },
}));
const router = vi.hoisted(() => ({ push: () => {}, replace: () => {}, refresh: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/LocalTime", () => ({ default: () => null }));
vi.mock("@/components/chat/ServerWorkspace", async () => {
  const { usePutOut } = await import("@/components/chat/GroupPeople");
  return {
    // The member list's own use of the removal (MembersList.submitForm) is `usePutOut`
    default: function Shared({ sealed }: { sealed: SealedServer }) {
      page.sealed = sealed;
      page.putOut = usePutOut("s1");
      return null;
    },
  };
});
const direct = vi.hoisted(() => ({
  subscribe: (listener: (signal: DirectSignal) => void) => {
    page.listeners.add(listener);
    return () => void page.listeners.delete(listener);
  },
}));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => direct }));
vi.mock("@/components/e2ee/E2eeProvider", () => ({ default: ({ children }: { children: ReactNode }) => children, useE2ee: () => page.phase }));
vi.mock("@/components/e2ee/IdentitySetup", () => ({ default: () => null }));

import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import { GroupPeopleProvider } from "@/components/chat/GroupPeople";
import DeviceJoinApproval from "@/components/server/DeviceJoinApproval";

let log: string[];
let opening: Promise<void>;
let owed: boolean;
let refusesCommit: boolean;
let epoch: number;
const device = () =>
  ({
    deviceId: "phone",
    state: "ready",
    close: () => {},
    voiceKey: async (groupId: string) => {
      log.push("voiceKey");
      return { groupId, epoch, key: {}, devices: [], ...(owed && { blocked: "owed_removal" }) };
    },
    forgetKeys: async () => {},
    waitingEnrolments: async () => [],
    applyRemovals: async () => ({ epoch: 1, removed: [] }),
    dm: { syncDevices: async () => ({ added: [] }), receiveMarkers: async () => ({ markers: {} }), deliverMarkers: async () => false },
    names: { receiveKeys: async () => ({ versions: [] }), hasKey: async () => false, wasSealed: async () => false },
    builds: { publish: async () => {}, warnings: async () => [] },
    people: {
      inside: async () => ({ people: [], held: false, removing: owed ? 1 : 0, dropping: false }),
      waiting: async () => [{ userId: "dave", key: "key-dave", short: "11111 22222 33333 44444", changed: false, kind: "request" }],
      approve: async (_: string, id: string) => void log.push(`approve ${id}`),
      withdraw: async (_: string, id: string) => void log.push(`withdraw ${id}`),
      refuse: async (_: string, id: string) => void log.push(`refuse ${id}`),
      refused: async (_: string, id: string) => void log.push(`refused ${id}`),
      carryOut: async () => ({ inside: true }),
      // Refused: from here on the device's own answer is that nothing may be sent. Taken: the group is an epoch further
      putOut: async (_: string, id: string) => {
        log.push(`putOut ${id}`);
        if (refusesCommit) owed = true;
        else epoch += 1;
      },
    },
    channels: {
      open: async () => {
        await opening;
        return { groupId: "g1", joined: true, made: false, skipped: [], restarted: [] };
      },
      replaced: async () => false,
      admit: async () => ({ added: [] }),
      receive: async () => ({ channels: [], changes: 0, rejected: 0 }),
    },
  }) as unknown as E2eeClient;

let root: Root;
let host: HTMLDivElement;
const me = { id: "me", name: "Mona", avatarId: null };
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
const draw = async () => {
  await act(async () =>
    root.render(
      <I18nProvider lang="en">
        <GroupPeopleProvider>
          <EncryptedServerWorkspace serverId="s1" header={null} initialChannels={[]} channelId={null} currentMember={{ id: "m1", role: "OWNER", user: me }} isRestricted={false} initialMembers={[me]} initialUnread={{}} />
        </GroupPeopleProvider>
      </I18nProvider>,
    ),
  );
  await settle();
};

beforeEach(() => {
  log = [];
  owed = false;
  refusesCommit = true;
  epoch = 4;
  opening = Promise.resolve();
  page.listeners.clear();
  page.phase = { kind: "open", client: device() };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a call while its own person removes somebody", () => {
  // Told by the page itself: a server that keeps still changes nothing
  it.each([
    ["refuses the commit", true],
    ["takes the commit and tells nobody", false],
  ])("closes its microphone or goes on under the next key: the server %s", async (_how, refuses) => {
    refusesCommit = refuses;
    await draw();
    const said: unknown[] = [];
    const call = { rekey: vi.fn(async () => {}), suspend: vi.fn(async () => {}) };
    const follower = new KeyFollower(page.sealed.voice, "lounge", (hold) => said.push(hold));
    await follower.start();
    follower.attach(call);
    await act(async () => page.putOut("dave"));
    await settle();
    expect(log).toContain("putOut dave");
    if (refuses) {
      expect(said).toContain("owed_removal");
      expect(said.at(-1)).toBe("owed_removal");
      // A blocked key is what closes the microphone (`rekey` in livekit-transport.ts); one that is not blocked would open it
      expect(call.rekey.mock.calls.length).toBeGreaterThan(0);
      for (const [key] of call.rekey.mock.calls as unknown as [{ blocked?: string }][]) expect(key.blocked).toBe("owed_removal");
    } else {
      expect(call.rekey).toHaveBeenCalledWith(expect.objectContaining({ epoch: 5 }));
    }
    follower.stop();
  });
});

describe("a call while its person removes somebody in another tab", () => {
  it("is told by the browser and closes its microphone, with a server that keeps still", async () => {
    await draw();
    const said: unknown[] = [];
    const call = { rekey: vi.fn(async () => {}), suspend: vi.fn(async () => {}) };
    const follower = new KeyFollower(page.sealed.voice, "lounge", (hold) => said.push(hold));
    await follower.start();
    follower.attach(call);
    // Another person's removal in the same browser is nothing to this call
    removalTeller("somebody-else")();
    await settle();
    log = [];
    await settle();
    expect(log).toEqual([]);
    owed = true;
    removalTeller("me")();
    await vi.waitFor(() => expect(said).toEqual(["owed_removal"]));
    follower.stop();
  });
});

describe("a removal while the page waits for the server", () => {
  it("reaches the device and the call also while the server holds back something else the page has asked for", async () => {
    let held = false;
    const client = page.phase.client as unknown as { channels: { receive: () => Promise<unknown> } };
    const receive = client.channels.receive;
    (client as unknown as { deliver: unknown }).deliver = async () => false;
    client.channels.receive = () => (held ? new Promise(() => {}) : receive());
    await draw();
    const said: unknown[] = [];
    const call = { rekey: vi.fn(async () => {}), suspend: vi.fn(async () => {}) };
    const follower = new KeyFollower(page.sealed.voice, "lounge", (hold) => said.push(hold));
    await follower.start();
    follower.attach(call);
    held = true;
    // Any event makes the page read; the server never answers that read
    await act(async () => [...page.listeners].forEach((l) => l({ type: "e2ee.message", groupId: "g1", epoch: 4, seq: 1 } as unknown as DirectSignal)));
    await settle();
    vi.useFakeTimers();
    await act(async () => page.putOut("dave"));
    await act(async () => void (await vi.advanceTimersByTimeAsync(600_000)));
    follower.stop();
    expect(log).toContain("putOut dave");
    // The key waits behind the same request, so the call has none and closes its microphone for that
    expect(said).toEqual(["no_key"]);
    expect(call.suspend).toHaveBeenCalled();
  });
});

describe("a removal pressed while the page is opening the group", () => {
  it("reaches the device as soon as the group is open, once", async () => {
    await draw();
    let done = () => {};
    opening = new Promise((resolve) => (done = resolve));
    await act(async () => [...page.listeners].forEach((listener) => listener({ type: "e2ee.group.restarted", serverId: "s1" } as DirectSignal)));
    await settle();
    await act(async () => page.putOut("dave"));
    expect(log).not.toContain("putOut dave");
    await act(async () => done());
    await settle();
    expect(log.filter((line) => line === "putOut dave")).toHaveLength(1);
  });
});

describe("a person refused after a press that failed", () => {
  it("takes the decision to let them in back from the device before the server is asked", async () => {
    const t = dictionary.en;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      const { decision } = JSON.parse(String(init.body)) as { decision: string };
      log.push(`server ${decision}`);
      return decision === "accept" ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ status: "refused" }) };
    });
    const client = page.phase.client as E2eeClient;
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DeviceJoinApproval serverId="s1" sealed pending={[{ userId: "dave", name: "Dave", avatarId: null, requestedAt: "2026-12-29T10:00:00.000Z" }]} profile="me" openDevice={async () => client} />
        </I18nProvider>,
      ),
    );
    await settle();
    const press = async (label: string) => {
      await act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
      await settle();
    };
    await press(t.letIn.letInLabel("Dave", "11111 22222 33333 44444"));
    expect(document.body.textContent).toContain(t.serverSettings.approvalFailed);
    await press(`${t.serverSettings.approvalRefuse} Dave`);
    expect(document.body.textContent).toContain(t.letIn.refused("Dave"));
    expect(log).toEqual(["approve dave", "server accept", "refuse dave", "server refuse", "refused dave"]);
  });
});
