import Link from "next/link";
import SignOutButton from "@/components/auth/SignOutButton";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";
import type { Suspension } from "@/lib/suspension";
import { pathTo } from "@/site/routes";

/** A time as the page writes it, in Swedish time whatever clock the server has. */
const timeText = (at: Date, dateLocale: string) =>
  at.toLocaleString(dateLocale, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Stockholm" });

/** Since when, until when, why, and where to object: the same lines on the start page and above the person's data. */
export function SuspensionFacts({ lang, user, className }: { lang: Lang; user: Suspension; className: string }) {
  const { t } = getT(lang);
  const s = t.suspension;
  return (
    <>
      {user.suspendedAt && (
        <p className={className}>
          {user.suspendedUntil
            ? s.period(timeText(user.suspendedAt, t.dateLocale), timeText(user.suspendedUntil, t.dateLocale))
            : s.periodOpen(timeText(user.suspendedAt, t.dateLocale))}
        </p>
      )}
      {user.suspensionReason && (
        <p className={className}>
          <strong>{s.reason}:</strong> {user.suspensionReason}
        </p>
      )}
      <p className={className}>
        {s.object} <a href={`mailto:${s.mail}`}>{s.mail}</a>. {s.number} <code>{user.id}</code>
      </p>
    </>
  );
}

/**
 * What a signed-in person whose account is suspended (src/lib/suspension.ts) sees in place of the app: that it is, until when,
 * why, how to object, and the way to their data. The public pages (the terms, the privacy policy) stay open to them. Somebody who
 * deleted the account while it was suspended has no data left (`hasData` false) and reads that the suspension goes on.
 */
export default function SuspendedScreen({ lang, user, hasData }: { lang: Lang; user: Suspension; hasData: boolean }) {
  const { t } = getT(lang);
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="ban" size={24} />
        </span>
        <h1 className="state-title">{t.suspension.title}</h1>
        <p className="state-text">{hasData ? t.suspension.text : t.suspension.deletedText}</p>
        <SuspensionFacts lang={lang} user={user} className="state-text" />
        {hasData && <p className="state-text">{t.suspension.data}</p>}
        <div className="beta-closed-actions">
          {hasData && (
            <Link href={pathTo(lang, "settings")} className="btn">
              {t.suspension.dataLink}
            </Link>
          )}
          <SignOutButton />
        </div>
      </div>
    </div>
  );
}
