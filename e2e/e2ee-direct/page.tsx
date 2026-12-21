// The page of the two-browser check of the direct messages (e2e/e2ee-direct.mjs): the messages page as MessagesPage draws it with the
// encryption switch on, EncryptedDirectWorkspace under E2eeProvider with the real device (OpenMLS in a worker). The person is the
// `mock-user` cookie (alice or bob) and the language `?lang=sv` or `?lang=en`.
import { createRoot } from "react-dom/client";
import { PanelTrack } from "@/components/chat/Panels";
import DirectProvider from "@/components/direct/DirectProvider";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { ConversationSummary } from "@/lib/direct";
import "@/styles/theme.scss";

const CONVERSATION = "11111111-1111-4111-8111-111111111111";
const A = { id: "u-alice", name: "Anna Svensson", avatarId: null };
const B = { id: "u-bob", name: "Bertil Karlsson", avatarId: null };

const query = new URLSearchParams(window.location.search);
const person = /(?:^|; )mock-user=bob/.test(document.cookie) ? "bob" : "alice";
const lang = query.get("lang") === "sv" ? "sv" : "en";
const me = person === "alice" ? A : B;
const other = person === "alice" ? B : A;
document.documentElement.lang = lang;

const row: ConversationSummary = { id: CONVERSATION, other, last: null, unread: 0, e2eeGroupId: null, legacy: false };

createRoot(document.getElementById("root")!).render(
  <I18nProvider lang={lang}>
    <DebugProvider>
      <BlocksProvider initial={[]}>
        <DirectProvider initialUnread={0}>
          <E2eeProvider enabled profile={me.id}>
            <PanelTrack className="server-chat-page has-panels direct-page" initial="chat">
              <EncryptedDirectWorkspace viewer={me} initialConversations={[row]} initialNow={new Date().toISOString()} active={{ id: CONVERSATION, other, canSend: true }} />
            </PanelTrack>
          </E2eeProvider>
        </DirectProvider>
      </BlocksProvider>
    </DebugProvider>
  </I18nProvider>,
);
