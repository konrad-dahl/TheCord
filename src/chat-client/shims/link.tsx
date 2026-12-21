// Stands in for "next/link" in the chat client's bundle: an <a> that goes to an address of this origin without loading the shell
// again, and is a plain link for anything else (a modified click, a new tab, another origin, a download).
import { forwardRef, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { navigate, resolveSameOrigin } from "./location";

type UrlObject = { pathname?: string | null; search?: string | null; query?: Record<string, string | number | boolean | undefined> | null; hash?: string | null };

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string | UrlObject;
  replace?: boolean;
  scroll?: boolean;
  prefetch?: boolean | null;
  shallow?: boolean;
  passHref?: boolean;
  legacyBehavior?: boolean;
};

function hrefOf(href: string | UrlObject): string {
  if (typeof href === "string") return href;
  const query = href.query
    ? new URLSearchParams(Object.entries(href.query).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined).map(([k, v]) => [k, String(v)])).toString()
    : "";
  const search = href.search ?? (query ? `?${query}` : "");
  return `${href.pathname ?? ""}${search}${href.hash ? (href.hash.startsWith("#") ? href.hash : `#${href.hash}`) : ""}`;
}

const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(props, ref) {
  // `prefetch`, `scroll`, `shallow`, `passHref` and `legacyBehavior` are Next's: this link has nothing to prefetch or to pass on
  const { href, replace, scroll, prefetch, shallow, passHref, legacyBehavior, onClick, target, download, ...rest } = props;
  void prefetch;
  void shallow;
  void passHref;
  void legacyBehavior;
  const to = hrefOf(href);
  return (
    <a
      {...rest}
      ref={ref}
      href={to}
      target={target}
      download={download}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if ((target && target !== "_self") || download !== undefined) return;
        if (!resolveSameOrigin(to)) return;
        event.preventDefault();
        navigate(to, replace ? "replace" : "push");
        void scroll;
      }}
    />
  );
});

export default Link;
