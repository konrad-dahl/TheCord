import type { Viewport } from "next";
import { siteViewport } from "./viewport";

/** The two versions of the look. Without a choice the page follows the device (`prefers-color-scheme` in theme.scss). */
export type Theme = "light" | "dark";

/**
 * The person's choice out of a request's Cookie header, or null for "as the device says". The cookie is `theme`, set in the browser by
 * ThemeChoice.tsx: a cookie and not local storage, because the choice is made on the main address and the chat, on an address of its
 * own, has to know it before it draws. The page uses it to draw itself; nothing is stored about the person.
 */
export function themeOf(cookieHeader: string | null | undefined): Theme | null {
  const found = /(?:^|;\s*)theme=(light|dark)(?:;|$)/.exec(cookieHeader ?? "");
  return found ? (found[1] as Theme) : null;
}

/** The page's ground in each version, for the browser's own bar: --color-bg-primary in theme.scss. */
export const GROUND: Record<Theme, string> = { light: "#efe8dc", dark: "#24211e" };

/** The viewport with the browser's bar in the colour of the page: the chosen version's, or the device's. */
export function viewportFor(theme: Theme | null): Viewport {
  return {
    ...siteViewport,
    themeColor: theme
      ? GROUND[theme]
      : [
          { media: "(prefers-color-scheme: light)", color: GROUND.light },
          { media: "(prefers-color-scheme: dark)", color: GROUND.dark },
        ],
  };
}
