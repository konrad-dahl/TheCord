// The header of the chat client: ChatHeader (src/components/ChatHeader.tsx) for the person /api/chat/me names, in place of the User
// row the server's frame reads. The same brand, navigation, language switch and picture, the picture linking to the account page on the
// main origin, because there is no Clerk on this origin.
import Link from "next/link";
import BuildInfo from "@/components/chat/BuildInfo";
import HeaderNav from "@/components/HeaderNav";
import HeaderProfile from "@/components/HeaderProfile";
import LangSwitch from "@/i18n/LangSwitch";
import type { Lang } from "@/i18n/dictionary";
import type { ChatMe } from "@/lib/chat-page-data/types";
import { pathTo } from "@/site/routes";

export default function ChatClientHeader({ lang, me }: { lang: Lang; me: ChatMe }) {
  return (
    <header className="header">
      <div className="header-container">
        <div className="header-nav">
          <Link href={pathTo(lang, "servers")} className="header-brand">
            TheCord
          </Link>
          <HeaderNav />
        </div>
        <div className="header-auth">
          <BuildInfo />
          <LangSwitch />
          <HeaderProfile lang={lang} user={me.user} href={`${me.mainOrigin}${pathTo(lang, "settings")}`} />
        </div>
      </div>
    </header>
  );
}
