// The server names another person on a page that is open: the page starts over with that person's device.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SealedServer } from "@/components/chat/sealed";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { E2eeClient } from "@/lib/e2ee/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: () => {}, replace: () => {}, refresh: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/chat/ServerWorkspace", () => ({ default: ({ sealed }: { sealed: SealedServer }) => <div>{sealed.notice}</div> }));
const direct = vi.hoisted(() => ({ subscribe: () => () => {} }));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => direct }));
vi.mock("@/components/e2ee/IdentitySetup", () => ({ default: () => null }));

import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import GroupPeople, { GroupPeopleProvider } from "@/components/chat/GroupPeople";
import E2eeProvider from "@/components/e2ee/E2eeProvider";

const user = (id: string, name: string) => ({ id, name, avatarId: null });
const alice = user("alice", "Alice");
const eve = user("eve", "Eve");
const inside = [
  { userId: "alice", key: "key-alice", devices: 1, state: "known", short: null },
  { userId: "eve", key: "key-eve", devices: 1, state: "unapproved", short: null },
];
const opened: string[] = [];
const openDevice = async (profile: string) => {
  opened.push(profile);
  return {
    deviceId: `phone-of-${profile}`,
    state: "ready",
    close: () => {},
    forgetKeys: async () => {},
    waitingEnrolments: async () => [],
    dm: { syncDevices: async () => ({ added: [] }), receiveMarkers: async () => ({ markers: {} }) },
    names: { receiveKeys: async () => ({ versions: [] }), hasKey: async () => false, wasSealed: async () => false },
    builds: { publish: async () => {}, warnings: async () => [] },
    people: { inside: async () => ({ people: inside, held: false, removing: 0, dropping: false }), waiting: async () => [] },
    channels: { open: async () => ({ groupId: "g1", joined: true, made: false, skipped: [] }), replaced: async () => false, admit: async () => ({ added: [] }), receive: async () => ({ channels: [], changes: 0, rejected: 0 }) },
  } as unknown as E2eeClient;
};

it("never shows one person's group as another's", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  // As ServerScreen puts them together (src/chat-client/screens.tsx)
  const draw = async (viewer: typeof alice) => {
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <GroupPeopleProvider>
            <E2eeProvider enabled profile={viewer.id} open={() => openDevice(viewer.id)}>
              <EncryptedServerWorkspace key="s1" serverId="s1" header={null} initialChannels={[]} channelId={null} currentMember={{ id: "m1", role: "GUEST", user: viewer }} isRestricted={false} initialMembers={[alice, eve]} initialUnread={{}} />
            </E2eeProvider>
            <GroupPeople />
          </GroupPeopleProvider>
        </I18nProvider>,
      ),
    );
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  };
  const row = (id: string) => host.querySelector(`[data-group-person="${id}"]`)?.textContent;
  await draw(alice);
  expect(host.querySelector("[data-group-differs]")).not.toBeNull();
  const before = opened.length;
  expect(row("eve")).toContain("Eve");
  // The page's data comes again (router.refresh), and the server says that the viewer is Eve
  await draw(eve);
  expect(opened.at(-1)).toBe("eve");
  expect(opened.slice(before).every((profile) => profile === "eve")).toBe(true);
  await act(async () => root.unmount());
  host.remove();
});
