// The page frame of the chat origin (docs/decisions/chat-origin.md): the same <html>, providers, header and footer as
// AppShell, with no Clerk in it, not the provider, not the account control and not the code behind them. This file and
// everything it imports must stay free of Clerk's client code: the chat origin holds the keys, and a test reads the build
// to see that no page of it references a file that holds Clerk's code (src/__tests__/chat-origin-build.test.ts).
import "@/styles/theme.scss";
import ChatHeader from "@/components/ChatHeader";
import BuildGuard from "@/components/chat/BuildGuard";
import { ChatOriginProvider } from "@/contexts/ChatOriginContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import { chatSplit } from "@/lib/chat-origin";
import { SITE } from "@/site/routes";
import SiteFrame from "./SiteFrame";
import { fontClasses } from "./fonts";

export default function ChatShell({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  // Only the proxy rewrites to the chat pages, and only with the split on. The fallback is for a build, which renders
  // without the environment and keeps nothing of it: every page here asks who is signed in, so none is prerendered.
  const chat = chatSplit() ?? { chat: SITE, main: SITE };
  return (
    <html lang={lang} className={fontClasses}>
      <body className="layout-body">
        <I18nProvider lang={lang}>
          <ChatOriginProvider main={chat.main}>
            <BuildGuard />
            <SiteFrame lang={lang} header={(user) => <ChatHeader lang={lang} user={user} chat={chat} />}>
              {children}
            </SiteFrame>
          </ChatOriginProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
