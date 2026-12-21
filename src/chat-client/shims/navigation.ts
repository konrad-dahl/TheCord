// Stands in for "next/navigation" in the chat client's bundle (scripts/build-chat-client.mjs aliases the module to this file), so the
// components that import it run unchanged. Only what the components use is here.
import { useMemo, useSyncExternalStore } from "react";
import { back, forward, getPlace, navigate, refreshPage, subscribe } from "./location";

export type AppRouterInstance = {
  push(href: string): void;
  replace(href: string): void;
  refresh(): void;
  back(): void;
  forward(): void;
  prefetch(href: string): void;
};

// One object for the life of the page, as Next gives one, so an effect that lists the router as a dependency does not run again.
const router: AppRouterInstance = {
  push: (href) => navigate(href, "push"),
  replace: (href) => navigate(href, "replace"),
  refresh: () => refreshPage(),
  back,
  forward,
  prefetch: () => {},
};

function useLocation() {
  return useSyncExternalStore(subscribe, getPlace, getPlace);
}

export function useRouter(): AppRouterInstance {
  return router;
}

export function usePathname(): string {
  return useLocation().pathname;
}

export function useSearchParams(): URLSearchParams {
  const { search } = useLocation();
  return useMemo(() => new URLSearchParams(search), [search]);
}

/** Next throws to stop the render and send the browser on; here the browser is sent on at once. */
export function redirect(href: string): never {
  navigate(href, "replace");
  throw new Error(`NEXT_REDIRECT ${href}`);
}

export class NotFoundError extends Error {
  readonly digest = "NEXT_HTTP_ERROR_FALLBACK;404";
  constructor() {
    super("NEXT_HTTP_ERROR_FALLBACK;404");
  }
}

/** Thrown to the app's error boundary, which draws the missing page. */
export function notFound(): never {
  throw new NotFoundError();
}
