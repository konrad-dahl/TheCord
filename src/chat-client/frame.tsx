// The frame of every chat screen, as SiteFrame draws it on the server: the build guard and the pinned build's details, the header, the prompt of the
// ten-minute rule, the screen, the footer, and the live connection of a person who has shown the second factor and accepted the
// terms. What the server's frame reads from the session, this one reads from /api/chat/me.
import type { ReactNode } from "react";
import ConditionalFooter from "@/components/ConditionalFooter";
import SkipLink from "@/components/SkipLink";
import ReverificationHost from "@/components/auth/ReverificationHost";
import BuildGuard from "@/components/chat/BuildGuard";
import BuildInfo from "@/components/chat/BuildInfo";
import DirectProvider from "@/components/direct/DirectProvider";
import RemovalWatch from "@/components/e2ee/RemovalWatch";
import NotificationBridge from "@/components/notifications/NotificationBridge";
import { ChatOriginProvider } from "@/contexts/ChatOriginContext";
import { DebugProvider } from "@/contexts/DebugContext";
import type { Lang } from "@/i18n/dictionary";
import { MAIN_ID } from "@/lib/main-content";
import type { ChatMe } from "@/lib/chat-page-data/types";
import ChatClientHeader from "./header";
import type { OpenDevice } from "./screens";

export default function ChatFrame({ lang, me, openDevice, children }: { lang: Lang; me: ChatMe; openDevice: OpenDevice; children: ReactNode }) {
  // A session that has not shown the second factor gets no live connection (the stream would be refused) and the screen shows the check
  const factors = me.secondFactor.step === "ok" ? me.factors : null;
  const frame = (
    <DebugProvider>
      <SkipLink />
      <ChatClientHeader lang={lang} me={me} />
      {factors && <ReverificationHost totp={factors.totp} passkeys={factors.passkeys} />}
      <main id={MAIN_ID} className="layout-main" tabIndex={-1}>{children}</main>
      <ConditionalFooter signedIn />
    </DebugProvider>
  );
  return (
    <ChatOriginProvider main={me.mainOrigin}>
      <BuildGuard />
      <BuildInfo />
      {me.unreadTotal !== null ? (
        <DirectProvider initialUnread={me.unreadTotal}>
          {frame}
          <NotificationBridge userId={me.user.id} />
          {/* The event is sent only while the server's encryption switch is on, so with it off no device is opened */}
          <RemovalWatch profile={me.user.id} open={openDevice} />
        </DirectProvider>
      ) : (
        frame
      )}
    </ChatOriginProvider>
  );
}
