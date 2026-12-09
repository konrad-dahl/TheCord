"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/servers", label: "Servers" },
  { href: "/settings", label: "Settings" },
];

/** The signed-in navigation. The page the visitor is on carries the amber underline. */
export default function HeaderNav() {
  const pathname = usePathname() ?? "";

  return (
    <nav className="header-nav-links" aria-label="Main">
      {links.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className="header-nav-link"
          aria-current={pathname === href || pathname.startsWith(href + "/") ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
