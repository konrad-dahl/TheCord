"use client";

import Link from "next/link";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/**
 * What a page shows when it fails while it is drawn: the same card as the missing page, with a way to draw it again and a way
 * home. Each language's group mounts it as its `error.tsx`, inside the group's layout, so the header and the footer stay.
 */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { lang, t } = useI18n();
  return (
    <div className="state-page">
      <div className="state-card" role="alert">
        <span className="state-icon">
          <Icon name="warning" size={22} />
        </span>
        <h1 className="state-title">{t.errorPage.title}</h1>
        <p className="state-text">{t.errorPage.text}</p>
        <div className="state-actions">
          <button type="button" className="btn" onClick={reset}>
            {t.errorPage.retry}
          </button>
          <Link href={pathTo(lang, "home")} className="btn btn-secondary">
            {t.errorPage.home}
          </Link>
        </div>
      </div>
    </div>
  );
}
