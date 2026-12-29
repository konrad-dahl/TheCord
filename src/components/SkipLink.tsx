"use client";

import { useI18n } from "@/i18n/I18nProvider";
import { MAIN_ID } from "@/lib/main-content";

/**
 * The first thing Tab reaches: past the header to the page's own content. It moves the focus itself and leaves the address
 * alone, whose fragment an invite link keeps its key in (InviteRedeem).
 */
export default function SkipLink() {
  const { t } = useI18n();
  return (
    <a
      className="skip-link"
      href={`#${MAIN_ID}`}
      onClick={(event) => {
        event.preventDefault();
        document.getElementById(MAIN_ID)?.focus();
      }}
    >
      {t.common.skipToContent}
    </a>
  );
}
