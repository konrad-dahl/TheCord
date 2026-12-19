// next/link for the two-browser channel check: an anchor.
import type { AnchorHTMLAttributes, ReactNode } from "react";

export default function Link({ href, children, ...rest }: { href: string | { pathname?: string }; children?: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <a href={typeof href === "string" ? href : (href.pathname ?? "/")} {...rest}>
      {children}
    </a>
  );
}
