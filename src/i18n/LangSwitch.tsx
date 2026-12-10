"use client";

import { useRouter } from "next/navigation";
import { LANG_COOKIE } from "./dictionary";
import { useI18n } from "./I18nProvider";

/**
 * The language switch in the header, the portfolio's: a small round button that names the other language
 * (SV on the English page, EN on the Swedish one). The choice goes in a cookie, so the server renders the
 * next request in that language, and the page renders again.
 */
export default function LangSwitch() {
  const router = useRouter();
  const { lang } = useI18n();
  const target = lang === "en" ? "sv" : "en";

  return (
    <button
      type="button"
      className="header-lang"
      lang={target}
      aria-label={lang === "en" ? "Byt till svenska" : "Switch to English"}
      onClick={() => {
        document.cookie = `${LANG_COOKIE}=${target}; path=/; max-age=31536000; SameSite=Lax`;
        router.refresh();
      }}
    >
      {target.toUpperCase()}
    </button>
  );
}
