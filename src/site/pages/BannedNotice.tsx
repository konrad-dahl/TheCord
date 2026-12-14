import Link from "next/link";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/**
 * What a banned person reads in place of the server or the invite: that they are banned from it, and the reason the owner
 * or the moderator gave. The invite page and the server's own page both show it.
 */
export default function BannedNotice({ lang, serverName, reason }: { lang: Lang; serverName: string; reason: string }) {
  const { t } = getT(lang);
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="ban" size={24} />
        </span>
        <h1 className="state-title">{t.moderation.bannedTitle}</h1>
        <p className="state-text">{t.moderation.bannedText(serverName)}</p>
        <p className="state-text">
          <strong>{t.moderation.bannedReason}:</strong> {reason}
        </p>
        <Link href={pathTo(lang, "servers")} className="btn">
          {t.common.yourServers}
        </Link>
      </div>
    </div>
  );
}
