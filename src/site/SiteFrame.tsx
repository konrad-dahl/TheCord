// What both page frames draw inside <body>: the header, the footer and the live connections of a signed-in person. The
// main origin's frame (AppShell) and the chat origin's (ChatShell) share it; they differ in the header, which on the main
// origin holds Clerk's account control and on the chat origin must not (docs/decisions/chat-origin.md). This file imports
// nothing of Clerk's, because ChatShell's pages must not reach any code of it.
import { headers } from "next/headers";
import type { User } from "@prisma/client";
import ConditionalFooter from "@/components/ConditionalFooter";
import { DebugProvider } from "@/contexts/DebugContext";
import DirectProvider from "@/components/direct/DirectProvider";
import NotificationBridge from "@/components/notifications/NotificationBridge";
import { getAuthenticatedUser } from "@/lib/auth";
import { getSecondFactorStep } from "@/lib/second-factor/step";
import ReverificationHost from "@/components/auth/ReverificationHost";
import { secondFactorExempt } from "@/lib/second-factor/config";
import { factorStatus } from "@/lib/second-factor/store";
import { unreadTotal } from "@/lib/direct";
import { hasAcceptedTerms } from "@/lib/terms";
import type { Lang } from "@/i18n/dictionary";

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
  const user = await getAuthenticatedUser(await headers());
  // A session that has not shown the second factor gets no live connection (the stream would be refused), and the pages
  // show the check in place of themselves. The prompt of the ten-minute rule needs to know which factors the person has.
  const second = user ? await getSecondFactorStep(user, await headers()) : null;
  const proven = second?.step === "ok";
  const factors = user && proven && !secondFactorExempt() ? await factorStatus(user.id) : null;
  const frame = (
    <DebugProvider>
      {header(user)}
      {factors && <ReverificationHost totp={factors.totp} passkeys={factors.passkeys} />}
      <main className="layout-main">{children}</main>
      <ConditionalFooter signedIn={Boolean(user)} />
    </DebugProvider>
  );
  // A person who has accepted the terms has one live connection for their direct messages and mentions, shared by the
  // header's count, the messages pages and the browser notifications. Without acceptance the stream would be refused,
  // so none is opened.
  const unread = user && proven && hasAcceptedTerms(user) ? await unreadTotal(user.id).catch((error) => {
        console.error("Unread direct messages:", error);
        return 0;
      }) : null;
  return user && unread !== null ? (
    <DirectProvider initialUnread={unread}>
      {frame}
      <NotificationBridge userId={user.id} />
    </DirectProvider>
  ) : (
    frame
  );
}
