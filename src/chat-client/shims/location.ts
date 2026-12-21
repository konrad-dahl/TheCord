// The chat client's own router state, which the shims for next/link and next/navigation share. The shell is one HTML file for every
// address, so the page the person is on is the address bar, and a "refresh" is a new read of that page's data from /api.
// Nothing here polls: a change of address, a click on a link and a call to refresh() are the only things that move it.

export type Place = { pathname: string; search: string };

type Listener = () => void;
type PageLoader = () => void | Promise<void>;

const listeners = new Set<Listener>();
let loader: PageLoader | null = null;
let owns: ((pathname: string) => boolean) | null = null;
let snapshot: Place = read();

function read(): Place {
  if (typeof window === "undefined") return { pathname: "/", search: "" };
  return { pathname: window.location.pathname, search: window.location.search };
}

function update() {
  const next = read();
  if (next.pathname === snapshot.pathname && next.search === snapshot.search) return;
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

if (typeof window !== "undefined") window.addEventListener("popstate", update);

/** For useSyncExternalStore. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPlace(): Place {
  return snapshot;
}

/** The address a link or router call names, resolved against the page, and only when it stays on this origin. */
export function resolveSameOrigin(href: string): URL | null {
  try {
    const url = new URL(href, window.location.href);
    return url.origin === window.location.origin ? url : null;
  } catch {
    return null;
  }
}

/**
 * Which paths of this origin the app draws itself. An address on this origin outside them (the settings, the start page) is the
 * server's to answer, so a link to it and a router call for it are a normal navigation. With none registered every path is the app's.
 */
export function setOwnedPaths(next: ((pathname: string) => boolean) | null): void {
  owns = next;
}

/** The address when it is on this origin and one the app draws itself; null for anything the browser should load. */
export function resolveOwned(href: string): URL | null {
  const url = resolveSameOrigin(href);
  return url && (!owns || owns(url.pathname)) ? url : null;
}

/** Goes to an address of this origin without loading the shell again; an address of another origin is a normal navigation. */
export function navigate(href: string, mode: "push" | "replace" = "push") {
  const url = resolveOwned(href);
  if (!url) {
    if (mode === "replace") window.location.replace(href);
    else window.location.assign(href);
    return;
  }
  const target = url.pathname + url.search + url.hash;
  if (mode === "replace") window.history.replaceState(null, "", target);
  else window.history.pushState(null, "", target);
  update();
  if (!url.hash) window.scrollTo(0, 0);
}

export function back() {
  window.history.back();
}

export function forward() {
  window.history.forward();
}

/** The app registers how the data of the current page is read; refresh() calls it. Returns the way to unregister. */
export function setPageLoader(next: PageLoader): () => void {
  loader = next;
  return () => {
    if (loader === next) loader = null;
  };
}

/** What `router.refresh()` does in Next: read the current page's data again. With no loader registered there is nothing to read. */
export function refreshPage(): void {
  if (!loader) return;
  void Promise.resolve(loader()).catch(() => {});
}
