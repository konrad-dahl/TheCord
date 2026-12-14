"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { useDirect } from "@/components/direct/DirectProvider";

/** The signed-in navigation. The page the visitor is on carries the amber underline. */
export default function HeaderNav() {
  const pathname = usePathname() ?? "";
  const { lang, t } = useI18n();
  const { enabled, unreadTotal } = useDirect();
  const links = [
    { href: pathTo(lang, "servers"), label: t.header.servers, count: 0 },
    { href: pathTo(lang, "messages"), label: t.header.messages, count: enabled ? unreadTotal : 0 },
    { href: pathTo(lang, "settings"), label: t.header.settings, count: 0 },
  ];

  return (
    <nav className="header-nav-links" aria-label={t.header.mainNav}>
      {links.map(({ href, label, count }) => (
        <Link
          key={href}
          href={href}
          className="header-nav-link"
          aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
          aria-label={count > 0 ? t.header.messagesUnread(count) : undefined}
        >
          {label}
          {count > 0 && (
            <span className="header-nav-count" aria-hidden="true">
              {count > 99 ? "99+" : count}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
