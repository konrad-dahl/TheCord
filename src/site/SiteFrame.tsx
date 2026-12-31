// What the page frame draws inside <body>: the header, the footer and the live connections of a signed-in person. The
// main origin's frame (AppShell) draws it; the chat client's frame (src/chat-client/frame.tsx) draws the same parts from
// /api/chat/me. The header differs: on the main origin it holds Clerk's account control (docs/decisions/chat-origin.md).
import { headers } from "next/headers";
import type { Account } from "@/lib/address";
import ConditionalFooter from "@/components/ConditionalFooter";
import SkipLink from "@/components/SkipLink";
import { DebugProvider } from "@/contexts/DebugContext";
import DirectProvider from "@/components/direct/DirectProvider";
import RemovalWatch from "@/components/e2ee/RemovalWatch";
import MutedServersMove from "@/components/notifications/MutedServersMove";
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
  header: (user: Account | null) => React.ReactNode;
  children: React.ReactNode;
}) {
  void lang;
  // The header and the footer follow who is signed in: a signed-in person's home is the app.
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);
  // A session that has not shown the second factor gets no live connection (the stream would be refused), and the pages
  // show the check in place of themselves. The prompt of the ten-minute rule needs to know which factors the person has.
  // A person who has accepted the terms has one live connection of their own, shared by every page. Without acceptance the
  // stream would be refused, so none is opened. What the frame needs is what GET /api/chat/me sends the chat client (lib/chat-page-data).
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
  return user && me && me.unreadTotal !== null ? (
    <DirectProvider>
      {frame}
      <MutedServersMove />
      {e2eeEnabled() && <RemovalWatch profile={user.id} />}
    </DirectProvider>
  ) : (
    frame
  );
}
