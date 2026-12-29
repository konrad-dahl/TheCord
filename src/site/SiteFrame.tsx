// What the page frame draws inside <body>: the header, the footer and the live connections of a signed-in person. The
// main origin's frame (AppShell) draws it; the chat client's frame (src/chat-client/frame.tsx) draws the same parts from
// /api/chat/me. The header differs: on the main origin it holds Clerk's account control (docs/decisions/chat-origin.md).
import { headers } from "next/headers";
import type { User } from "@prisma/client";
import ConditionalFooter from "@/components/ConditionalFooter";
import SkipLink from "@/components/SkipLink";
import { DebugProvider } from "@/contexts/DebugContext";
import DirectProvider from "@/components/direct/DirectProvider";
import RemovalWatch from "@/components/e2ee/RemovalWatch";
import NotificationBridge from "@/components/notifications/NotificationBridge";
import { getAuthenticatedUser } from "@/lib/auth";
import { loadMe } from "@/lib/chat-page-data/me";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import ReverificationHost from "@/components/auth/ReverificationHost";
import type { Lang } from "@/i18n/dictionary";
import { MAIN_ID } from "@/lib/main-content";

export default async function SiteFrame({
  lang,
  header,
  children,
}: {
  lang: Lang;
  header: (user: User | null) => React.ReactNode;
  children: React.ReactNode;
}) {
  void lang;
  // The header and the footer follow who is signed in: a signed-in person's home is the app.
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);
  // A session that has not shown the second factor gets no live connection (the stream would be refused), and the pages
  // show the check in place of themselves. The prompt of the ten-minute rule needs to know which factors the person has.
  // A person who has accepted the terms has one live connection for their direct messages and mentions, shared by the
  // header's count, the messages pages and the browser notifications. Without acceptance the stream would be refused,
  // so none is opened. What the frame needs is what GET /api/chat/me sends the chat client (lib/chat-page-data).
  const me = user ? await loadMe(user, headersList, { renew: false }) : null;
  const proven = me?.secondFactor.step === "ok";
  const factors = me && proven ? me.factors : null;
  const frame = (
    <DebugProvider>
      <SkipLink />
      {header(user)}
      {factors && <ReverificationHost totp={factors.totp} passkeys={factors.passkeys} />}
      <main id={MAIN_ID} className="layout-main" tabIndex={-1}>{children}</main>
      <ConditionalFooter signedIn={Boolean(user)} />
    </DebugProvider>
  );
  const unread = me?.unreadTotal ?? null;
  return user && unread !== null ? (
    <DirectProvider initialUnread={unread}>
      {frame}
      <NotificationBridge userId={user.id} />
      {e2eeEnabled() && <RemovalWatch profile={user.id} />}
    </DirectProvider>
  ) : (
    frame
  );
}
