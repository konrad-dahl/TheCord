import type { ReactNode } from "react";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";
import RichText from "@/site/RichText";

/**
 * The card of the sign-in page: the mark, the heading, one line about what the button does, the button itself (`children`)
 * and the line about the terms under it. The page puts Clerk's starter in it; nothing else here knows about Clerk.
 */
export default function SignInCard({ lang, children }: { lang: Lang; children: ReactNode }) {
  const { t } = getT(lang);
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="lock" size={22} />
        </span>
        <h1 className="state-title">{t.header.signIn}</h1>
        <p className="state-text">{t.landing.signInLead}</p>
        <div className="state-actions">{children}</div>
        <p className="state-fine">
          <RichText lang={lang} text={t.landing.consent} />
        </p>
      </div>
    </div>
  );
}
