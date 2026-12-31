"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/** The signed-in navigation. The page the visitor is on carries the amber underline. */
export default function HeaderNav() {
  const pathname = usePathname() ?? "";
  const { lang, t } = useI18n();
  const links = [
    { href: pathTo(lang, "servers"), label: t.header.servers },
    { href: pathTo(lang, "messages"), label: t.header.messages },
    { href: pathTo(lang, "settings"), label: t.header.settings },
  ];

  return (
    <nav className="header-nav-links" aria-label={t.header.mainNav}>
      {links.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className="header-nav-link"
          aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
