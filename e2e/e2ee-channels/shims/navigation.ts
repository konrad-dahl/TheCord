// next/navigation for the two-browser channel check: the page is not served by Next, so a move is a plain navigation of the window.
export const useRouter = () => ({
  push: (href: string) => window.location.assign(href),
  replace: (href: string) => window.location.replace(href),
  refresh: () => undefined,
  back: () => window.history.back(),
  prefetch: () => undefined,
});
export const usePathname = () => window.location.pathname;
export const useSearchParams = () => new URLSearchParams(window.location.search);
