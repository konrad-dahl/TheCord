"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { otherLang } from "@/site/routes";
import { useI18n } from "./I18nProvider";

const subscribeToHash = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};

/**
 * The language switch in the header, the portfolio's: a small round link that names the other language
 * (SV on the English page, EN on the Swedish one) and leads to the same page in it. It is an ordinary link,
 * so crawlers and middle-click work, and no cookie is involved. The fragment of the address goes along: the invite page keeps
 * its secret there, and a switch that dropped it would leave the person at an invite that no longer says what it was.
 */
export default function LangSwitch() {
  const path = usePathname() ?? "";
  const { lang } = useI18n();
  const target = lang === "en" ? "sv" : "en";
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash, () => "");

  return (
    <Link
      className="header-lang"
      href={`${otherLang(lang, path)}${hash}`}
      hrefLang={target}
      lang={target}
      aria-label={lang === "en" ? "Byt till svenska" : "Switch to English"}
    >
      {target.toUpperCase()}
    </Link>
  );
}
