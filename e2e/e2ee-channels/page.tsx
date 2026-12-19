// The page of the two-browser channel check (e2e/e2ee-channels.mjs): the channel page of a server as ServerChatPage draws it, with
// the real device (OpenMLS in a worker) under E2eeProvider. the person is the `mock-user` cookie, the channel `?channel=<id>` or the path /servers/s1/<id>, and `?switch=off` for the page as it is
// with the encryption switch off (the plaintext workspace, no provider, no device).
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

declare global {
  interface Window {
    workersMade: number;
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
// The person is the one the host signed in (the `mock-user` cookie); a move to /servers/s1/<channel> keeps it
const person = /(?:^|; )mock-user=bob/.test(document.cookie) || query.get("as") === "bob" ? "bob" : "alice";
const off = query.get("switch") === "off";
const inPath = /^\/servers\/s1\/([^/?]+)/.exec(window.location.pathname)?.[1];
const S = "s1";
const GENERAL = "11111111-aaaa-4111-8111-111111111111";
const RANDOM = "22222222-aaaa-4222-8222-222222222222";
const A = { id: "u-alice", name: "Anna Svensson", avatarId: null };
const B = { id: "u-bob", name: "Bertil Karlsson", avatarId: null };
const channel = (id: string, name: string, position: number) => ({ id, name, position, topic: null, isPrivate: false, kind: "TEXT" as const, serverId: S, createdAt: "2026-12-14T09:00:00.000Z" });
const CHANNELS = [channel(GENERAL, "general", 0), channel(RANDOM, "random", 1)];
const me = person === "alice" ? A : B;

const props = {
  serverId: S,
  header: <h1>Crew</h1>,
  initialChannels: CHANNELS,
  channelId: inPath ?? query.get("channel") ?? GENERAL,
  currentMember: { id: `member-${person}`, role: (person === "alice" ? "OWNER" : "GUEST") as "OWNER" | "GUEST", user: me },
  isRestricted: false,
  initialMembers: [A, B],
  initialRoles: { [A.id]: "OWNER", [B.id]: "GUEST" } as Record<string, "OWNER" | "GUEST">,
  initialUnread: {},
  otherMentions: 0,
};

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
