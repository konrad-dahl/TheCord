import type { Account } from "@/lib/address";
import Link from "next/link";
import HeaderNav from "@/components/HeaderNav";
import HeaderProfile from "@/components/HeaderProfile";
import LangSwitch from "@/i18n/LangSwitch";
import { getT, type Lang } from "@/i18n/dictionary";
import { startUrl, type ChatSplit } from "@/lib/chat-origin";
import { pathTo } from "@/site/routes";

/**
 * The header of the chat origin (docs/decisions/chat-origin.md). It is Header without Clerk's account control, which would
 * bring Clerk's script into the origin that holds the keys: the account page and the sign-in are on the main origin, and
 * these are links to it. Its own file, so that the page frame can load it only where it is used.
 */
export default function ChatHeader({ lang, user, chat }: { lang: Lang; user: Account | null; chat: ChatSplit }) {
  const { t } = getT(lang);
  return (
    <header className="header">
      <div className="header-container">
        <div className="header-nav">
          <Link href={pathTo(lang, user ? "servers" : "home")} className="header-brand">
            TheCord
          </Link>
          {user && <HeaderNav />}
        </div>
        <div className="header-auth">
          <LangSwitch />
          {user ? (
            <HeaderProfile lang={lang} user={user} href={`${chat.main}${pathTo(lang, "settings")}`} />
          ) : (
            <a className="btn btn-signin" href={startUrl(chat, pathTo(lang, "servers"))}>
              {t.header.signIn}
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
