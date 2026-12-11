"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { otherLang } from "@/site/routes";
import { useI18n } from "./I18nProvider";

/**
 * The language switch in the header, the portfolio's: a small round link that names the other language
 * (SV on the English page, EN on the Swedish one) and leads to the same page in it. It is an ordinary link,
 * so crawlers and middle-click work, and no cookie is involved.
 */
export default function LangSwitch() {
  const path = usePathname() ?? "";
  const { lang } = useI18n();
  const target = lang === "en" ? "sv" : "en";

  return (
    <Link
      className="header-lang"
      href={otherLang(lang, path)}
      hrefLang={target}
      lang={target}
      aria-label={lang === "en" ? "Byt till svenska" : "Switch to English"}
    >
      {target.toUpperCase()}
    </Link>
  );
}
