// The page of the two-browser channel check (e2e/e2ee-channels.mjs): the channel page of a server as ServerChatPage draws it, with
// the real device (OpenMLS in a worker) under E2eeProvider. the person is the `mock-user` cookie, the channel `?channel=<id>` or the path /servers/00000000-aaaa-4000-8000-000000000001/<id>, and `?switch=off` for the page as it is
// with the encryption switch off (the plaintext workspace, no provider, no device).
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import DirectProvider from "@/components/direct/DirectProvider";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { ServerNameText } from "@/components/chat/SealedNames";
import { useE2ee } from "@/components/e2ee/E2eeProvider";

declare global {
  interface Window {
    workersMade: number;
    /** The owner switches the server from this page: seals the names on the device and stores them (what the settings page's switch does). */
    switchServer: () => Promise<void>;
  }
}
// Counts the workers the page starts, for the check that a switch that is off starts none.
window.workersMade = 0;
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    window.workersMade += 1;
  }
};

const query = new URLSearchParams(window.location.search);
// The person is the one the host signed in (the `mock-user` cookie); a move to /servers/00000000-aaaa-4000-8000-000000000001/<channel> keeps it
const person = /(?:^|; )mock-user=bob/.test(document.cookie) || query.get("as") === "bob" ? "bob" : "alice";
const off = query.get("switch") === "off";
const inPath = /^\/servers\/00000000-aaaa-4000-8000-000000000001\/([^/?]+)/.exec(window.location.pathname)?.[1];
const S = "00000000-aaaa-4000-8000-000000000001";
const GENERAL = "11111111-aaaa-4111-8111-111111111111";
const RANDOM = "22222222-aaaa-4222-8222-222222222222";
const A = { id: "u-alice", name: "Anna Svensson", avatarId: null };
const B = { id: "u-bob", name: "Bertil Karlsson", avatarId: null };
const REAL_NAMES: Record<string, string> = { server: "Crew", [GENERAL]: "general", [RANDOM]: "random" };
// What the host says the server holds now: before the owner's switch the plain names, after it the row's id as the name and the sealed bytes beside it
const state = (await fetch("/api/e2e/state").then((r) => r.json())) as { serverNameSealed: string | null; channels: { id: string; name: string; nameSealed?: string; position: number; topic: null; isPrivate: boolean; kind: "TEXT"; serverId: string; createdAt: string }[] };
const CHANNELS = state.channels;
const me = person === "alice" ? A : B;

const props = {
  serverId: S,
  header: <h1>{state.serverNameSealed ? <ServerNameText plain="" sealed /> : "Crew"}</h1>,
  serverNameSealed: state.serverNameSealed,
  initialChannels: CHANNELS,
  channelId: inPath ?? query.get("channel") ?? GENERAL,
  currentMember: { id: `member-${person}`, role: (person === "alice" ? "OWNER" : "GUEST") as "OWNER" | "GUEST", user: me },
  isRestricted: false,
  initialMembers: [A, B],
  initialRoles: { [A.id]: "OWNER", [B.id]: "GUEST" } as Record<string, "OWNER" | "GUEST">,
  initialUnread: {},
  otherMentions: 0,
};

/** Gives the page the owner's switch: the names are sealed by the device in the worker and sent to the host, which stands in for the switch route. */
function Switcher() {
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  useEffect(() => {
    if (!client) return;
    window.switchServer = async () => {
      const names = await client.names.switchNames({ id: S, name: REAL_NAMES.server }, [GENERAL, RANDOM].map((id) => ({ id, name: REAL_NAMES[id] })));
      const res = await fetch(`/api/servers/${S}/e2ee/switch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ acknowledged: true, names }) });
      if (!res.ok) throw new Error(`the switch answered ${res.status}`);
    };
  }, [client]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <I18nProvider lang="en">
    <DebugProvider>
      <BlocksProvider initial={[]}>
        <DirectProvider initialUnread={0}>
          <PresenceProvider>
            <PanelTrack className="server-chat-page has-panels" initial="chat">
              {off ? (
                <ServerWorkspace {...props} />
              ) : (
                <E2eeProvider enabled profile={me.id}>
                  <Switcher />
                  <EncryptedServerWorkspace key={S} {...props} />
                </E2eeProvider>
              )}
            </PanelTrack>
          </PresenceProvider>
        </DirectProvider>
      </BlocksProvider>
    </DebugProvider>
  </I18nProvider>,
);
